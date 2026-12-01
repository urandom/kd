(function() {
    function NetworkPolicy() {
        this.namespace = "";
        this.labels = {};
    }

    // Reports whether the label selector matches the given labels, including
    // its match expressions. An empty selector matches everything.
    NetworkPolicy.prototype.selects = function(selector, labels) {
        labels = labels || {}
        var matchLabels = selector.MatchLabels || {}
        var matched = Object.keys(matchLabels).every(function(key) {
            return labels[key] == matchLabels[key]
        })

        return matched && (selector.MatchExpressions || []).every(function(expr) {
            var has = labels.hasOwnProperty(expr.Key)
            var values = expr.Values || []
            switch (String(expr.Operator)) {
            case "In":
                return has && values.indexOf(labels[expr.Key]) != -1
            case "NotIn":
                return !has || values.indexOf(labels[expr.Key]) == -1
            case "Exists":
                return has
            case "DoesNotExist":
                return !has
            }
            return false
        })
    }

    NetworkPolicy.prototype.onObjectSelected = function(obj) {
        if (objectType(obj) == "Pod") {
            this.namespace = obj.Namespace
            this.labels = {}
            Object.keys(obj.Labels || {}).forEach(function(key) {
                this.labels[key] = obj.Labels[key]
            }.bind(this))

            return {"Label": "Network policies", "Callback": this.actionCallback.bind(this)}
        }

        return null
    }

    NetworkPolicy.prototype.actionCallback = function() {
        var policies = {}
        kd.Client().NetworkingV1().NetworkPolicies(this.namespace).List(ctx, {}).Items.forEach(function(item) {
            if (this.selects(item.Spec.PodSelector, this.labels)) {
                policies[item.Name] = ptr(item)
            }
        }.bind(this))

        var names = Object.keys(policies)
        if (!names.length) {
            kd.Display("No network policies select this pod")
            return
        }

        var name = names[0]
        if (names.length > 1) {
            // Displays a list dialog with the string array, returning the
            // user-selected one
            name = kd.PickFrom("Network policies", names)
        }

        if (policies[name]) {
            kd.Display(policies[name])
        }
    }

    NetworkPolicy.prototype.controllerFactory = function(obj, podTree) {
        // Only match labels are supported by the tree. An empty pod selector,
        // which applies to every pod in the namespace, shows no pods.
        return GenericCtrl(obj, "Network Policy", obj.Spec.PodSelector.MatchLabels || {}, podTree)
    }

    NetworkPolicy.prototype.list = function(c, ns, opts) {
        var list = c.NetworkingV1().NetworkPolicies(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.controllerFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    NetworkPolicy.prototype.watch = function(c, ns, opts) {
        return c.NetworkingV1().NetworkPolicies(ns).Watch(ctx, opts)
    }

    NetworkPolicy.prototype.update = function(c, obj) {
        c.NetworkingV1().NetworkPolicies(obj.Namespace).Update(ctx, obj, {})
    }

    NetworkPolicy.prototype.del = function(c, obj, opts) {
        c.NetworkingV1().NetworkPolicies(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    NetworkPolicy.prototype.peers = function(peers) {
        if (!peers || !peers.length) {
            return "anywhere"
        }

        return peers.map(function(peer) {
            if (peer.IPBlock != null) {
                var except = peer.IPBlock.Except || []
                return except.length ? sprintf("%s except %s", peer.IPBlock.CIDR, except.join(",")) : peer.IPBlock.CIDR
            }

            var parts = []
            if (peer.NamespaceSelector != null) {
                parts.push("ns{" + this.selectorString(peer.NamespaceSelector) + "}")
            }
            if (peer.PodSelector != null) {
                parts.push("pods{" + this.selectorString(peer.PodSelector) + "}")
            }
            return parts.join(" ")
        }.bind(this)).join(", ")
    }

    NetworkPolicy.prototype.ports = function(ports) {
        if (!ports || !ports.length) {
            return "all ports"
        }

        return ports.map(function(port) {
            var protocol = port.Protocol != null ? deref(port.Protocol) : "TCP"
            if (port.Port == null) {
                return protocol
            }
            var p = port.Port.String()
            if (port.EndPort != null) {
                p += "-" + deref(port.EndPort)
            }
            return p + "/" + protocol
        }).join(", ")
    }

    NetworkPolicy.prototype.selectorString = function(selector) {
        var parts = Object.keys(selector.MatchLabels || {}).map(function(key) {
            return key + "=" + selector.MatchLabels[key]
        })
        ;(selector.MatchExpressions || []).forEach(function(expr) {
            parts.push(sprintf("%s %s (%s)", expr.Key, expr.Operator, (expr.Values || []).join(",")))
        })

        return parts.length ? parts.join(", ") : "all"
    }

    NetworkPolicy.prototype.summary = function(obj) {
        var summary = sprintf(
            "[skyblue::b]Pod Selector:[white::-] %s\n" +
            "[skyblue::b]Policy Types:[white::-] %s\n",
            this.selectorString(obj.Spec.PodSelector),
            (obj.Spec.PolicyTypes || []).join(", ")
        )

        var ingress = obj.Spec.Ingress || []
        var egress = obj.Spec.Egress || []
        summary += sprintf("[skyblue::b]Ingress Rules:[white::-] %d\n", ingress.length)
        ingress.forEach(function(rule) {
            summary += sprintf("  from %s on %s\n", this.peers(rule.From), this.ports(rule.Ports))
        }.bind(this))
        summary += sprintf("[skyblue::b]Egress Rules:[white::-] %d\n", egress.length)
        egress.forEach(function(rule) {
            summary += sprintf("  to %s on %s\n", this.peers(rule.To), this.ports(rule.Ports))
        }.bind(this))

        return summary
    }

    var networkPolicy = new NetworkPolicy()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(networkPolicy.onObjectSelected.bind(networkPolicy))

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("NetworkPolicy", {
        "Factory": networkPolicy.controllerFactory.bind(networkPolicy),
        "List": networkPolicy.list.bind(networkPolicy),
        "Watch": networkPolicy.watch.bind(networkPolicy),
        "Update": networkPolicy.update.bind(networkPolicy),
        "Delete": networkPolicy.del.bind(networkPolicy)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("NetworkPolicy", networkPolicy.summary.bind(networkPolicy))
})()
