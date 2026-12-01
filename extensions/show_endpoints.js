(function() {
    function Endpoints() {
        this.namespace = "";
        this.name = "";
    }

    Endpoints.prototype.onObjectSelected = function(obj) {
        if (objectType(obj) != "Service" || obj.Spec.Type == "ExternalName") {
            return null
        }

        this.namespace = obj.Namespace
        this.name = obj.Name

        return {"Label": "Endpoints", "Callback": this.actionCallback.bind(this)}
    }

    Endpoints.prototype.actionCallback = function() {
        var slices = kd.Client().DiscoveryV1().EndpointSlices(this.namespace).List(ctx, {
            "LabelSelector": "kubernetes.io/service-name=" + this.name
        }).Items

        var ready = []
        var notReady = []
        var ports = []
        slices.forEach(function(slice) {
            ;(slice.Ports || []).forEach(function(port) {
                var p = sprintf("%s %d/%s",
                    derefString(port.Name) || "<unnamed>",
                    port.Port != null ? deref(port.Port) : 0,
                    port.Protocol != null ? deref(port.Protocol) : "TCP")
                if (ports.indexOf(p) == -1) {
                    ports.push(p)
                }
            })

            ;(slice.Endpoints || []).forEach(function(ep) {
                var target = ep.TargetRef != null ? sprintf(" (%s %s)", ep.TargetRef.Kind, ep.TargetRef.Name) : ""
                var line = "  " + (ep.Addresses || []).join(", ") + target
                if (ep.Conditions.Ready == null || deref(ep.Conditions.Ready)) {
                    ready.push(line)
                } else {
                    notReady.push(line)
                }
            })
        })

        var text = sprintf("Endpoints of service %s/%s\n\n", this.namespace, this.name)
        text += sprintf("Ports: %s\n\n", ports.length ? ports.join(", ") : "none")
        text += sprintf("Ready (%d):\n%s\n\n", ready.length, ready.join("\n"))
        text += sprintf("Not ready (%d):\n%s\n", notReady.length, notReady.join("\n"))

        kd.Display(text)
    }

    var endpoints = new Endpoints()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(endpoints.onObjectSelected.bind(endpoints))
})()
