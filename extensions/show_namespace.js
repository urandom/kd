(function() {
    function Namespace() {
        this.name = "";
    }

    Namespace.prototype.onObjectSelected = function(obj) {
        if (!obj.Namespace) {
            return null
        }

        this.name = obj.Namespace

        return {"Label": "Namespace", "Callback": this.actionCallback.bind(this)}
    }

    Namespace.prototype.actionCallback = function() {
        kd.Display(kd.Client().CoreV1().Namespaces().Get(ctx, this.name, {}))
    }

    Namespace.prototype.update = function(c, obj) {
        c.CoreV1().Namespaces().Update(ctx, obj, {})
    }

    Namespace.prototype.summary = function(obj) {
        var labels = Object.keys(obj.Labels || {}).sort().map(function(key) {
            return key + "=" + obj.Labels[key]
        })

        var summary = sprintf("[skyblue::b]Status:[white::-] %s\n", obj.Status.Phase)
        if (labels.length) {
            summary += sprintf("[skyblue::b]Labels:[white::-] %s\n", labels.join(", "))
        }

        var quotas = kd.Client().CoreV1().ResourceQuotas(obj.Name).List(ctx, {}).Items
        var limits = kd.Client().CoreV1().LimitRanges(obj.Name).List(ctx, {}).Items
        summary += sprintf(
            "[skyblue::b]Resource Quotas:[white::-] %d\n" +
            "[skyblue::b]Limit Ranges:[white::-] %d\n",
            quotas.length, limits.length
        )

        return summary
    }

    var namespace = new Namespace()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(namespace.onObjectSelected.bind(namespace))

    // Deleting a namespace takes everything in it along, so only editing is
    // supported
    kd.RegisterControllerOperator("Namespace", {
        "Update": namespace.update.bind(namespace)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("Namespace", namespace.summary.bind(namespace))
})()
