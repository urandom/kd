(function() {
    function ServiceAccount() {
        this.namespace = "";
        this.name = "";
        this.bindings = {};
    }

    ServiceAccount.prototype.onObjectSelected = function(obj) {
        if (objectType(obj) == "Pod") {
            if (!obj.Spec.ServiceAccountName) {
                return null
            }

            this.namespace = obj.Namespace
            this.name = obj.Spec.ServiceAccountName

            return {"Label": "Service Account", "Callback": this.actionCallback.bind(this)}
        } else if (objectType(obj) == "ServiceAccount") {
            this.namespace = obj.Namespace
            this.name = obj.Name

            return {"Label": "Role bindings", "Callback": this.bindingsActionCallback.bind(this)}
        }

        return null
    }

    ServiceAccount.prototype.actionCallback = function() {
        // Client holds the k8s.Client object
        var sa = kd.Client().CoreV1().ServiceAccounts(this.namespace).Get(ctx, this.name, {})

        // Display can show plain text, or a k8s object
        kd.Display(sa)
    }

    ServiceAccount.prototype.bindingsActionCallback = function() {
        var c = kd.Client()
        var bindings = {}
        var matches = function(binding) {
            return (binding.Subjects || []).some(function(subject) {
                return subject.Kind == "ServiceAccount" &&
                    subject.Name == this.name &&
                    subject.Namespace == this.namespace
            }.bind(this))
        }.bind(this)

        c.RbacV1().RoleBindings(this.namespace).List(ctx, {}).Items.forEach(function(item) {
            if (matches(item)) {
                bindings["RoleBinding/" + item.Name] = ptr(item)
            }
        })
        c.RbacV1().ClusterRoleBindings().List(ctx, {}).Items.forEach(function(item) {
            if (matches(item)) {
                bindings["ClusterRoleBinding/" + item.Name] = ptr(item)
            }
        })

        var names = Object.keys(bindings)
        if (!names.length) {
            kd.Display(sprintf("No role bindings found for service account %s/%s", this.namespace, this.name))
            return
        }

        var name = names[0]
        if (names.length > 1) {
            // Displays a list dialog with the string array, returning the
            // user-selected one
            name = kd.PickFrom("Role bindings", names)
        }

        if (bindings[name]) {
            kd.Display(bindings[name])
        }
    }

    ServiceAccount.prototype.controllerFactory = function(obj, podTree) {
        return GenericCtrl(obj, "Service Account", {}, podTree)
    }

    ServiceAccount.prototype.list = function(c, ns, opts) {
        var list = c.CoreV1().ServiceAccounts(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.controllerFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    ServiceAccount.prototype.watch = function(c, ns, opts) {
        return c.CoreV1().ServiceAccounts(ns).Watch(ctx, opts)
    }

    ServiceAccount.prototype.update = function(c, obj) {
        c.CoreV1().ServiceAccounts(obj.Namespace).Update(ctx, obj, {})
    }

    ServiceAccount.prototype.del = function(c, obj, opts) {
        c.CoreV1().ServiceAccounts(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    ServiceAccount.prototype.summary = function(obj) {
        var summary = ""
        var secrets = (obj.Secrets || []).map(function(s) { return s.Name })
        var pullSecrets = (obj.ImagePullSecrets || []).map(function(s) { return s.Name })

        if (secrets.length) {
            summary += sprintf("[skyblue::b]Secrets:[white::-] %s\n", secrets.join(", "))
        }
        if (pullSecrets.length) {
            summary += sprintf("[skyblue::b]Image Pull Secrets:[white::-] %s\n", pullSecrets.join(", "))
        }
        if (obj.AutomountServiceAccountToken != null) {
            summary += sprintf("[skyblue::b]Automount Token:[white::-] %t\n", obj.AutomountServiceAccountToken)
        }

        return summary
    }

    var serviceAccount = new ServiceAccount()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(serviceAccount.onObjectSelected.bind(serviceAccount))

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("ServiceAccount", {
        "Factory": serviceAccount.controllerFactory.bind(serviceAccount),
        "List": serviceAccount.list.bind(serviceAccount),
        "Watch": serviceAccount.watch.bind(serviceAccount),
        "Update": serviceAccount.update.bind(serviceAccount),
        "Delete": serviceAccount.del.bind(serviceAccount)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("ServiceAccount", serviceAccount.summary.bind(serviceAccount))
})()
