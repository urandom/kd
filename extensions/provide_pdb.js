(function() {
    function PDB() {
    }

    PDB.prototype.controllerFactory = function(obj, podTree) {
        var selector = obj.Spec.Selector ? obj.Spec.Selector.MatchLabels : {}
        return GenericCtrl(obj, "Pod Disruption Budget", selector || {}, podTree)
    }

    PDB.prototype.list = function(c, ns, opts) {
        var list = c.PolicyV1().PodDisruptionBudgets(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.controllerFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    PDB.prototype.watch = function(c, ns, opts) {
        return c.PolicyV1().PodDisruptionBudgets(ns).Watch(ctx, opts)
    }

    PDB.prototype.update = function(c, obj) {
        c.PolicyV1().PodDisruptionBudgets(obj.Namespace).Update(ctx, obj, {})
    }

    PDB.prototype.del = function(c, obj, opts) {
        c.PolicyV1().PodDisruptionBudgets(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    PDB.prototype.summary = function(obj) {
        var summary = ""
        if (obj.Spec.MinAvailable != null) {
            summary += sprintf("[skyblue::b]Min Available:[white::-] %s\n", obj.Spec.MinAvailable.String())
        }
        if (obj.Spec.MaxUnavailable != null) {
            summary += sprintf("[skyblue::b]Max Unavailable:[white::-] %s\n", obj.Spec.MaxUnavailable.String())
        }

        summary += sprintf(
            "[skyblue::b]Healthy:[white::-] %d current, %d desired, %d expected\n" +
            "[skyblue::b]Disruptions Allowed:[white::-] %d\n",
            obj.Status.CurrentHealthy, obj.Status.DesiredHealthy, obj.Status.ExpectedPods,
            obj.Status.DisruptionsAllowed
        )

        if (obj.Spec.UnhealthyPodEvictionPolicy != null) {
            summary += sprintf("[skyblue::b]Unhealthy Pod Eviction:[white::-] %s\n", deref(obj.Spec.UnhealthyPodEvictionPolicy))
        }

        return summary
    }

    var pdb = new PDB()

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("PodDisruptionBudget", {
        "Factory": pdb.controllerFactory.bind(pdb),
        "List": pdb.list.bind(pdb),
        "Watch": pdb.watch.bind(pdb),
        "Update": pdb.update.bind(pdb),
        "Delete": pdb.del.bind(pdb)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("PodDisruptionBudget", pdb.summary.bind(pdb))
})()
