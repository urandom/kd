(function() {
    // Cluster-scoped classes referenced by namespaced objects. They are not
    // listed in the namespace tree, but are reachable through actions.
    function Classes() {
        this.storageClass = "";
        this.ingressClass = "";
        this.priorityClass = "";
    }

    Classes.prototype.onStorageObjectSelected = function(obj) {
        var type = objectType(obj)
        if (type == "PersistentVolumeClaim") {
            this.storageClass = derefString(obj.Spec.StorageClassName)
        } else if (type == "PersistentVolume") {
            this.storageClass = obj.Spec.StorageClassName
        } else {
            return null
        }

        if (!this.storageClass) {
            return null
        }

        return {"Label": "Storage Class", "Callback": this.storageClassCallback.bind(this)}
    }

    Classes.prototype.storageClassCallback = function() {
        kd.Display(kd.Client().StorageV1().StorageClasses().Get(ctx, this.storageClass, {}))
    }

    Classes.prototype.onIngressSelected = function(obj) {
        if (objectType(obj) != "Ingress") {
            return null
        }

        this.ingressClass = derefString(obj.Spec.IngressClassName)
        if (!this.ingressClass) {
            return null
        }

        return {"Label": "Ingress Class", "Callback": this.ingressClassCallback.bind(this)}
    }

    Classes.prototype.ingressClassCallback = function() {
        kd.Display(kd.Client().NetworkingV1().IngressClasses().Get(ctx, this.ingressClass, {}))
    }

    Classes.prototype.onPodSelected = function(obj) {
        if (objectType(obj) != "Pod" || !obj.Spec.PriorityClassName) {
            return null
        }

        this.priorityClass = obj.Spec.PriorityClassName

        return {"Label": "Priority Class", "Callback": this.priorityClassCallback.bind(this)}
    }

    Classes.prototype.priorityClassCallback = function() {
        kd.Display(kd.Client().SchedulingV1().PriorityClasses().Get(ctx, this.priorityClass, {}))
    }

    Classes.prototype.isDefault = function(obj, annotation) {
        return (obj.Annotations || {})[annotation] == "true"
    }

    Classes.prototype.storageClassSummary = function(obj) {
        var params = Object.keys(obj.Parameters || {}).map(function(key) {
            return key + "=" + obj.Parameters[key]
        })

        var summary = sprintf(
            "[skyblue::b]Provisioner:[white::-] %s\n" +
            "[skyblue::b]Default:[white::-] %t\n" +
            "[skyblue::b]Reclaim Policy:[white::-] %s\n" +
            "[skyblue::b]Binding Mode:[white::-] %s\n" +
            "[skyblue::b]Allow Expansion:[white::-] %t\n",
            obj.Provisioner,
            this.isDefault(obj, "storageclass.kubernetes.io/is-default-class"),
            obj.ReclaimPolicy != null ? deref(obj.ReclaimPolicy) : "Delete",
            obj.VolumeBindingMode != null ? deref(obj.VolumeBindingMode) : "Immediate",
            obj.AllowVolumeExpansion != null && deref(obj.AllowVolumeExpansion)
        )

        if (params.length) {
            summary += sprintf("[skyblue::b]Parameters:[white::-] %s\n", params.join(", "))
        }

        return summary
    }

    Classes.prototype.ingressClassSummary = function(obj) {
        return sprintf(
            "[skyblue::b]Controller:[white::-] %s\n" +
            "[skyblue::b]Default:[white::-] %t\n",
            obj.Spec.Controller,
            this.isDefault(obj, "ingressclass.kubernetes.io/is-default-class")
        )
    }

    Classes.prototype.priorityClassSummary = function(obj) {
        return sprintf(
            "[skyblue::b]Value:[white::-] %d\n" +
            "[skyblue::b]Global Default:[white::-] %t\n" +
            "[skyblue::b]Preemption Policy:[white::-] %s\n" +
            "[skyblue::b]Description:[white::-] %s\n",
            obj.Value,
            obj.GlobalDefault,
            obj.PreemptionPolicy != null ? deref(obj.PreemptionPolicy) : "PreemptLowerPriority",
            obj.Description
        )
    }

    var classes = new Classes()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(classes.onStorageObjectSelected.bind(classes))
    kd.RegisterActionOnObjectSelected(classes.onIngressSelected.bind(classes))
    kd.RegisterActionOnObjectSelected(classes.onPodSelected.bind(classes))

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("StorageClass", {
        "Update": function(c, obj) { c.StorageV1().StorageClasses().Update(ctx, obj, {}) },
        "Delete": function(c, obj, opts) { c.StorageV1().StorageClasses().Delete(ctx, obj.Name, opts) }
    })
    kd.RegisterControllerOperator("IngressClass", {
        "Update": function(c, obj) { c.NetworkingV1().IngressClasses().Update(ctx, obj, {}) },
        "Delete": function(c, obj, opts) { c.NetworkingV1().IngressClasses().Delete(ctx, obj.Name, opts) }
    })
    kd.RegisterControllerOperator("PriorityClass", {
        "Update": function(c, obj) { c.SchedulingV1().PriorityClasses().Update(ctx, obj, {}) },
        "Delete": function(c, obj, opts) { c.SchedulingV1().PriorityClasses().Delete(ctx, obj.Name, opts) }
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("StorageClass", classes.storageClassSummary.bind(classes))
    kd.RegisterObjectSummaryProvider("IngressClass", classes.ingressClassSummary.bind(classes))
    kd.RegisterObjectSummaryProvider("PriorityClass", classes.priorityClassSummary.bind(classes))
})()
