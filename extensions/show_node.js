(function() {
    function Node() {
        this.name = "";
    }

    Node.prototype.onObjectSelected = function(obj) {
        if (objectType(obj) == "Pod" && obj.Spec.NodeName) {
            this.name = obj.Spec.NodeName

            return {"Label": "Node", "Callback": this.actionCallback.bind(this)}
        }

        return null
    }

    Node.prototype.actionCallback = function() {
        // Client holds the k8s.Client object
        var node = kd.Client().CoreV1().Nodes().Get(ctx, this.name, {})

        // Display can show plain text, or a k8s object
        kd.Display(node)
    }

    Node.prototype.update = function(c, obj) {
        c.CoreV1().Nodes().Update(ctx, obj, {})
    }

    Node.prototype.del = function(c, obj, opts) {
        c.CoreV1().Nodes().Delete(ctx, obj.Name, opts)
    }

    Node.prototype.summary = function(obj) {
        var ready = "Unknown"
        ;(obj.Status.Conditions || []).forEach(function(cond) {
            if (cond.Type == "Ready") {
                ready = cond.Status
            }
        })

        var roles = []
        Object.keys(obj.Labels || {}).forEach(function(label) {
            var prefix = "node-role.kubernetes.io/"
            if (label.indexOf(prefix) == 0) {
                roles.push(label.substring(prefix.length))
            }
        })

        var addresses = []
        ;(obj.Status.Addresses || []).forEach(function(addr) {
            addresses.push(sprintf("%s (%s)", addr.Address, addr.Type))
        })

        var taints = []
        ;(obj.Spec.Taints || []).forEach(function(taint) {
            taints.push(sprintf("%s=%s:%s", taint.Key, taint.Value, taint.Effect))
        })

        var info = obj.Status.NodeInfo
        var summary = sprintf(
            "[skyblue::b]Ready:[white::-] %s\n" +
            "[skyblue::b]Schedulable:[white::-] %t\n" +
            "[skyblue::b]Roles:[white::-] %s\n" +
            "[skyblue::b]Kubelet:[white::-] %s\n" +
            "[skyblue::b]OS:[white::-] %s %s (%s)\n" +
            "[skyblue::b]Runtime:[white::-] %s\n",
            ready,
            !obj.Spec.Unschedulable,
            roles.join(", "),
            info.KubeletVersion,
            info.OperatingSystem, info.Architecture, info.OSImage,
            info.ContainerRuntimeVersion
        )

        if (addresses.length) {
            summary += sprintf("[skyblue::b]Addresses:[white::-] %s\n", addresses.join(", "))
        }

        // ResourceList is exposed through its Go methods, which return a zero
        // quantity for missing resources
        var capacity = obj.Status.Capacity
        var allocatable = obj.Status.Allocatable
        if (capacity) {
            summary += sprintf(
                "[skyblue::b]Allocatable/Capacity:[white::-] cpu %s/%s, memory %s/%s, pods %s/%s\n",
                allocatable ? allocatable.Cpu().String() : "?", capacity.Cpu().String(),
                allocatable ? allocatable.Memory().String() : "?", capacity.Memory().String(),
                allocatable ? allocatable.Pods().String() : "?", capacity.Pods().String()
            )
        }

        if (taints.length) {
            summary += sprintf("[skyblue::b]Taints:[white::-] %s\n", taints.join(", "))
        }

        return summary
    }

    var node = new Node()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(node.onObjectSelected.bind(node))

    // Nodes are cluster-scoped, so they are not listed in the namespace tree.
    // Only register the callbacks that allow editing and deleting them.
    kd.RegisterControllerOperator("Node", {
        "Update": node.update.bind(node),
        "Delete": node.del.bind(node)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("Node", node.summary.bind(node))
})()
