(function() {
    function Role() {
        this.namespace = "";
        this.roleRef = null;
    }

    Role.prototype.onObjectSelected = function(obj) {
        var type = objectType(obj)
        if (type == "RoleBinding" || type == "ClusterRoleBinding") {
            this.namespace = obj.Namespace
            this.roleRef = obj.RoleRef

            return {"Label": this.roleRef.Kind == "ClusterRole" ? "Cluster Role" : "Role", "Callback": this.actionCallback.bind(this)}
        }

        return null
    }

    Role.prototype.actionCallback = function() {
        // Client holds the k8s.Client object
        var c = kd.Client()
        var role
        if (this.roleRef.Kind == "ClusterRole") {
            role = c.RbacV1().ClusterRoles().Get(ctx, this.roleRef.Name, {})
        } else {
            role = c.RbacV1().Roles(this.namespace).Get(ctx, this.roleRef.Name, {})
        }

        // Display can show plain text, or a k8s object
        kd.Display(role)
    }

    Role.prototype.controllerFactory = function(obj, podTree) {
        return GenericCtrl(obj, "Role", {}, podTree)
    }

    Role.prototype.list = function(c, ns, opts) {
        var list = c.RbacV1().Roles(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.controllerFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    Role.prototype.watch = function(c, ns, opts) {
        return c.RbacV1().Roles(ns).Watch(ctx, opts)
    }

    Role.prototype.update = function(c, obj) {
        c.RbacV1().Roles(obj.Namespace).Update(ctx, obj, {})
    }

    Role.prototype.del = function(c, obj, opts) {
        c.RbacV1().Roles(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    Role.prototype.updateCluster = function(c, obj) {
        c.RbacV1().ClusterRoles().Update(ctx, obj, {})
    }

    Role.prototype.delCluster = function(c, obj, opts) {
        c.RbacV1().ClusterRoles().Delete(ctx, obj.Name, opts)
    }

    Role.prototype.summary = function(obj) {
        var rules = obj.Rules || []
        var summary = sprintf("[skyblue::b]Rules:[white::-] %d\n", rules.length)

        rules.forEach(function(rule) {
            var targets = (rule.Resources || []).map(function(res) {
                var group = (rule.APIGroups || []).filter(function(g) { return g != "" }).join(",")
                return group ? res + "." + group : res
            })
            targets = targets.concat(rule.NonResourceURLs || [])
            if (rule.ResourceNames && rule.ResourceNames.length) {
                targets = targets.map(function(t) { return t + "[" + rule.ResourceNames.join(",") + "]" })
            }

            summary += sprintf("  %s: [white::b]%s[white::-]\n", targets.join(", "), (rule.Verbs || []).join(", "))
        })

        if (obj.AggregationRule) {
            summary += sprintf("[skyblue::b]Aggregated:[white::-] %d selectors\n", (obj.AggregationRule.ClusterRoleSelectors || []).length)
        }

        return summary
    }

    var role = new Role()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(role.onObjectSelected.bind(role))

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("Role", {
        "Factory": role.controllerFactory.bind(role),
        "List": role.list.bind(role),
        "Watch": role.watch.bind(role),
        "Update": role.update.bind(role),
        "Delete": role.del.bind(role)
    })

    // Cluster roles are cluster-scoped and are not listed in the namespace
    // tree. They are reachable via the "Cluster Role" action of a binding.
    kd.RegisterControllerOperator("ClusterRole", {
        "Update": role.updateCluster.bind(role),
        "Delete": role.delCluster.bind(role)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("Role", role.summary.bind(role))
    kd.RegisterObjectSummaryProvider("ClusterRole", role.summary.bind(role))
})()
