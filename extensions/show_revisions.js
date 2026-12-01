(function() {
    function Revisions() {
        this.namespace = "";
        this.uid = "";
    }

    Revisions.prototype.onObjectSelected = function(obj) {
        if (objectType(obj) != "Deployment") {
            return null
        }

        this.namespace = obj.Namespace
        this.uid = obj.UID

        return {"Label": "Revisions", "Callback": this.actionCallback.bind(this)}
    }

    Revisions.prototype.revision = function(obj) {
        return parseInt((obj.Annotations || {})["deployment.kubernetes.io/revision"] || "0", 10)
    }

    Revisions.prototype.actionCallback = function() {
        var revisions = {}
        var replicaSets = kd.Client().AppsV1().ReplicaSets(this.namespace).List(ctx, {}).Items.filter(function(rs) {
            return (rs.OwnerReferences || []).some(function(ref) {
                return ref.UID == this.uid
            }.bind(this))
        }.bind(this))

        replicaSets.sort(function(a, b) {
            return this.revision(b) - this.revision(a)
        }.bind(this))

        var labels = replicaSets.map(function(rs) {
            var label = sprintf("Revision %d: %s (%d replicas)", this.revision(rs), rs.Name, rs.Status.Replicas)
            revisions[label] = ptr(rs)
            return label
        }.bind(this))

        if (!labels.length) {
            kd.Display("No revisions found")
            return
        }

        var label = labels[0]
        if (labels.length > 1) {
            // Displays a list dialog with the string array, returning the
            // user-selected one
            label = kd.PickFrom("Revisions", labels)
        }

        if (revisions[label]) {
            kd.Display(revisions[label])
        }
    }

    Revisions.prototype.update = function(c, obj) {
        c.AppsV1().ReplicaSets(obj.Namespace).Update(ctx, obj, {})
    }

    Revisions.prototype.del = function(c, obj, opts) {
        c.AppsV1().ReplicaSets(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    Revisions.prototype.summary = function(obj) {
        var images = obj.Spec.Template.Spec.Containers.map(function(container) {
            return container.Image
        })

        return sprintf(
            "[skyblue::b]Revision:[white::-] %d\n" +
            "[skyblue::b]Replicas:[white::-] %d ready, %d current, %d desired\n" +
            "[skyblue::b]Images:[white::-] %s\n",
            this.revision(obj),
            obj.Status.ReadyReplicas, obj.Status.Replicas,
            obj.Spec.Replicas != null ? deref(obj.Spec.Replicas) : 1,
            images.join(", ")
        )
    }

    var revisions = new Revisions()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(revisions.onObjectSelected.bind(revisions))

    // Replica sets are reachable through the revisions of their deployment
    kd.RegisterControllerOperator("ReplicaSet", {
        "Update": revisions.update.bind(revisions),
        "Delete": revisions.del.bind(revisions)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("ReplicaSet", revisions.summary.bind(revisions))
})()
