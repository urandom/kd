(function() {
    function RoleBinding() {
        // The namespace of the currently listed tree. Cluster role bindings
        // are shown only if they bind a service account from it.
        this.treeNamespace = "";
        this.namespace = "";
        this.kind = "";
        this.name = "";
    }

    RoleBinding.prototype.onObjectSelected = function(obj) {
        var type = objectType(obj)
        if (type == "Role" || type == "ClusterRole") {
            this.namespace = obj.Namespace
            this.kind = type
            this.name = obj.Name

            return {"Label": "Role bindings", "Callback": this.actionCallback.bind(this)}
        }

        return null
    }

    RoleBinding.prototype.actionCallback = function() {
        var c = kd.Client()
        var bindings = {}
        var matches = function(binding) {
            return binding.RoleRef.Kind == this.kind && binding.RoleRef.Name == this.name
        }.bind(this)

        // Role bindings may reference cluster roles as well. For those, look
        // through all namespaces.
        var ns = this.kind == "Role" ? this.namespace : ""
        c.RbacV1().RoleBindings(ns).List(ctx, {}).Items.forEach(function(item) {
            if (matches(item)) {
                bindings["RoleBinding/" + item.Namespace + "/" + item.Name] = ptr(item)
            }
        })
        if (this.kind == "ClusterRole") {
            c.RbacV1().ClusterRoleBindings().List(ctx, {}).Items.forEach(function(item) {
                if (matches(item)) {
                    bindings["ClusterRoleBinding/" + item.Name] = ptr(item)
                }
            })
        }

        var names = Object.keys(bindings)
        if (!names.length) {
            kd.Display(sprintf("No bindings found for %s %s", this.kind, this.name))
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

    RoleBinding.prototype.controllerFactory = function(obj, podTree) {
        return GenericCtrl(obj, "Role Binding", {}, podTree)
    }

    RoleBinding.prototype.list = function(c, ns, opts) {
        var list = c.RbacV1().RoleBindings(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.controllerFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    RoleBinding.prototype.watch = function(c, ns, opts) {
        return c.RbacV1().RoleBindings(ns).Watch(ctx, opts)
    }

    RoleBinding.prototype.update = function(c, obj) {
        c.RbacV1().RoleBindings(obj.Namespace).Update(ctx, obj, {})
    }

    RoleBinding.prototype.del = function(c, obj, opts) {
        c.RbacV1().RoleBindings(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    RoleBinding.prototype.bindsTreeNamespace = function(obj) {
        if (this.treeNamespace == "") {
            return true
        }

        return (obj.Subjects || []).some(function(subject) {
            return subject.Kind == "ServiceAccount" && subject.Namespace == this.treeNamespace
        }.bind(this))
    }

    RoleBinding.prototype.clusterControllerFactory = function(obj, podTree) {
        // Returning null makes the tree skip this binding
        if (!this.bindsTreeNamespace(obj)) {
            return null
        }

        return GenericCtrl(obj, "Cluster Role Binding", {}, podTree)
    }

    RoleBinding.prototype.clusterList = function(c, ns, opts) {
        this.treeNamespace = ns

        var list = c.RbacV1().ClusterRoleBindings().List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                var ctrl = this.clusterControllerFactory(ptr(item), tree)
                if (ctrl) {
                    controllers.push(ctrl)
                }
            }.bind(this))

            return controllers
        }.bind(this)
    }

    RoleBinding.prototype.clusterWatch = function(c, ns, opts) {
        return c.RbacV1().ClusterRoleBindings().Watch(ctx, opts)
    }

    RoleBinding.prototype.clusterUpdate = function(c, obj) {
        c.RbacV1().ClusterRoleBindings().Update(ctx, obj, {})
    }

    RoleBinding.prototype.clusterDel = function(c, obj, opts) {
        c.RbacV1().ClusterRoleBindings().Delete(ctx, obj.Name, opts)
    }

    RoleBinding.prototype.summary = function(obj) {
        var subjects = (obj.Subjects || []).map(function(subject) {
            var name = subject.Namespace ? subject.Namespace + "/" + subject.Name : subject.Name
            return sprintf("%s (%s)", name, subject.Kind)
        })

        return sprintf(
            "[skyblue::b]Role:[white::-] %s/%s\n" +
            "[skyblue::b]Subjects:[white::-] %s\n",
            obj.RoleRef.Kind, obj.RoleRef.Name,
            subjects.join(", ")
        )
    }

    var roleBinding = new RoleBinding()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(roleBinding.onObjectSelected.bind(roleBinding))

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("RoleBinding", {
        "Factory": roleBinding.controllerFactory.bind(roleBinding),
        "List": roleBinding.list.bind(roleBinding),
        "Watch": roleBinding.watch.bind(roleBinding),
        "Update": roleBinding.update.bind(roleBinding),
        "Delete": roleBinding.del.bind(roleBinding)
    })

    kd.RegisterControllerOperator("ClusterRoleBinding", {
        "Factory": roleBinding.clusterControllerFactory.bind(roleBinding),
        "List": roleBinding.clusterList.bind(roleBinding),
        "Watch": roleBinding.clusterWatch.bind(roleBinding),
        "Update": roleBinding.clusterUpdate.bind(roleBinding),
        "Delete": roleBinding.clusterDel.bind(roleBinding)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("RoleBinding", roleBinding.summary.bind(roleBinding))
    kd.RegisterObjectSummaryProvider("ClusterRoleBinding", roleBinding.summary.bind(roleBinding))
})()
