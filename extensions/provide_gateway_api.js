(function() {
    var group = "gateway.networking.k8s.io"

    var resources = {
        "Gateway": gvr(group, "v1", "gateways"),
        "GatewayClass": gvr(group, "v1", "gatewayclasses"),
        "HTTPRoute": gvr(group, "v1", "httproutes"),
        "GRPCRoute": gvr(group, "v1", "grpcroutes")
    }
    var routeKinds = ["HTTPRoute", "GRPCRoute"]

    // Returns the value at the given path of an unstructured object, or
    // undefined if any part of it is missing
    function field(obj) {
        var v = obj.Object
        for (var i = 1; i < arguments.length; i++) {
            if (v == null) {
                return undefined
            }
            v = v[arguments[i]]
        }
        return v == null ? undefined : v
    }

    function condition(conditions, type) {
        var found = null
        ;(conditions || []).forEach(function(cond) {
            if (cond.type == type) {
                found = cond
            }
        })
        return found
    }

    function conditionText(conditions, type) {
        var cond = condition(conditions, type)
        if (!cond) {
            return "Unknown"
        }
        if (cond.status == "True") {
            return "True"
        }
        return sprintf("[orange::-]%s (%s)[white::-]", cond.status, cond.message || cond.reason || "")
    }

    function client(kind, ns) {
        var c = kd.Client().Dynamic().Resource(resources[kind])
        return ns === undefined ? c : c.Namespace(ns)
    }

    function name(item) {
        return field(item, "metadata", "name")
    }

    function namespace(item) {
        return field(item, "metadata", "namespace")
    }

    // Shows the single item, or lets the user pick one if there are several
    function pickAndDisplay(title, items, label) {
        if (!items.length) {
            kd.Display("No " + title.toLowerCase() + " found")
            return
        }

        var byLabel = {}
        var labels = items.map(function(item) {
            var l = label(item)
            byLabel[l] = item
            return l
        })

        var choice = labels[0]
        if (labels.length > 1) {
            // Displays a list dialog with the string array, returning the
            // user-selected one
            choice = kd.PickFrom(title, labels)
        }

        if (byLabel[choice]) {
            kd.Display(byLabel[choice])
        }
    }

    // Returns the names of the services the route sends traffic to, in its
    // own namespace
    function backendServices(route) {
        var services = []
        ;(field(route, "spec", "rules") || []).forEach(function(rule) {
            ;(rule.backendRefs || []).forEach(function(ref) {
                var isService = (ref.kind || "Service") == "Service" && !ref.group
                var sameNamespace = !ref.namespace || ref.namespace == namespace(route)
                if (isService && sameNamespace && services.indexOf(ref.name) == -1) {
                    services.push(ref.name)
                }
            })
        })
        return services
    }

    // Returns the gateways the route attaches to, as namespace/name
    function parentGateways(route) {
        return (field(route, "spec", "parentRefs") || []).filter(function(ref) {
            return (ref.kind || "Gateway") == "Gateway" && (ref.group || group) == group
        }).map(function(ref) {
            return (ref.namespace || namespace(route)) + "/" + ref.name
        })
    }

    function GatewayAPI() {
    }

    GatewayAPI.prototype.operator = function(kind, category, namespaced, factory) {
        var op = {
            "Update": function(c, obj) {
                var r = c.Dynamic().Resource(resources[kind])
                ;(namespaced ? r.Namespace(obj.GetNamespace()) : r).Update(ctx, obj.Unstructured, {})
            },
            "Delete": function(c, obj, opts) {
                var r = c.Dynamic().Resource(resources[kind])
                ;(namespaced ? r.Namespace(obj.GetNamespace()) : r).Delete(ctx, obj.GetName(), opts)
            }
        }

        if (factory) {
            op["Factory"] = factory
            op["List"] = function(c, ns, opts) {
                var list = c.Dynamic().Resource(resources[kind]).Namespace(ns).List(ctx, opts)
                return function(tree) {
                    return list.Items.map(function(item) {
                        return factory(item, tree)
                    })
                }
            }
            op["Watch"] = function(c, ns, opts) {
                return c.Dynamic().Resource(resources[kind]).Namespace(ns).Watch(ctx, opts)
            }
        }

        return op
    }

    GatewayAPI.prototype.gatewayFactory = function(obj, podTree) {
        // Gateways are implemented by pods managed elsewhere
        return GenericCtrl(obj, "Gateway", {}, podTree)
    }

    GatewayAPI.prototype.routeFactory = function(category) {
        return function(obj, podTree) {
            // A tree entry can only have one selector, so pods are shown only
            // when the route sends its traffic to a single service
            var selector = {}
            var services = backendServices(obj)
            if (services.length == 1) {
                podTree.Controllers.forEach(function(controller) {
                    if (controller.Category() == "Service" && controller.GetObjectMeta().GetName() == services[0]) {
                        selector = controller.Selector()
                    }
                })
            }
            return GenericCtrl(obj, category, selector, podTree)
        }
    }

    GatewayAPI.prototype.onRouteSelected = function(obj) {
        if (routeKinds.indexOf(String(objectType(obj))) == -1) {
            return null
        }

        var gateways = parentGateways(obj)
        if (!gateways.length) {
            return null
        }

        return {"Label": "Gateways", "Callback": function() {
            var items = gateways.map(function(ref) {
                var parts = ref.split("/")
                return client("Gateway", parts[0]).Get(ctx, parts[1], {})
            })
            pickAndDisplay("Gateways", items, function(item) {
                return namespace(item) + "/" + name(item)
            })
        }}
    }

    GatewayAPI.prototype.onGatewaySelected = function(obj) {
        if (objectType(obj) != "Gateway") {
            return null
        }

        var ref = obj.GetNamespace() + "/" + obj.GetName()

        return {"Label": "Routes", "Callback": function() {
            this.displayRoutes(function(route) {
                return parentGateways(route).indexOf(ref) != -1
            })
        }.bind(this)}
    }

    GatewayAPI.prototype.onGatewayClassSelected = function(obj) {
        var className = objectType(obj) == "Gateway" && field(obj, "spec", "gatewayClassName")
        if (!className) {
            return null
        }

        return {"Label": "Gateway Class", "Callback": function() {
            kd.Display(client("GatewayClass").Get(ctx, className, {}))
        }}
    }

    GatewayAPI.prototype.onServiceSelected = function(obj) {
        if (objectType(obj) != "Service") {
            return null
        }

        var ns = obj.Namespace
        var svc = obj.Name

        return {"Label": "Routes", "Callback": function() {
            this.displayRoutes(function(route) {
                return namespace(route) == ns && backendServices(route).indexOf(svc) != -1
            }, ns)
        }.bind(this)}
    }

    // Displays the routes of all served kinds that satisfy the filter
    GatewayAPI.prototype.displayRoutes = function(filter, ns) {
        var routes = []
        routeKinds.forEach(function(kind) {
            if (!resources[kind]) {
                return
            }
            client(kind, ns === undefined ? "" : ns).List(ctx, {}).Items.forEach(function(item) {
                if (filter(item)) {
                    routes.push(item)
                }
            })
        })

        pickAndDisplay("Routes", routes, function(item) {
            return sprintf("%s %s/%s", field(item, "kind"), namespace(item), name(item))
        })
    }

    GatewayAPI.prototype.gatewaySummary = function(obj) {
        var conditions = field(obj, "status", "conditions")
        var summary = sprintf(
            "[skyblue::b]Class:[white::-] %s\n" +
            "[skyblue::b]Accepted:[white::-] %s\n" +
            "[skyblue::b]Programmed:[white::-] %s\n",
            field(obj, "spec", "gatewayClassName") || "",
            conditionText(conditions, "Accepted"),
            conditionText(conditions, "Programmed")
        )

        var addresses = (field(obj, "status", "addresses") || []).map(function(addr) {
            return addr.value
        })
        if (addresses.length) {
            summary += sprintf("[skyblue::b]Addresses:[white::-] %s\n", addresses.join(", "))
        }

        var listenerStatus = {}
        ;(field(obj, "status", "listeners") || []).forEach(function(status) {
            listenerStatus[status.name] = status
        })

        var listeners = field(obj, "spec", "listeners") || []
        summary += sprintf("[skyblue::b]Listeners:[white::-] %d\n", listeners.length)
        listeners.forEach(function(listener) {
            var status = listenerStatus[listener.name] || {}
            var line = sprintf("  %s: %s/%d", listener.name, listener.protocol, listener.port)
            if (listener.hostname) {
                line += " " + listener.hostname
            }
            line += sprintf(", %d routes", status.attachedRoutes || 0)

            var programmed = condition(status.conditions, "Programmed")
            if (programmed && programmed.status != "True") {
                line += sprintf(" [orange::-](%s)[white::-]", programmed.message || programmed.reason || "not programmed")
            }
            summary += line + "\n"
        })

        return summary
    }

    GatewayAPI.prototype.gatewayClassSummary = function(obj) {
        return sprintf(
            "[skyblue::b]Controller:[white::-] %s\n" +
            "[skyblue::b]Accepted:[white::-] %s\n",
            field(obj, "spec", "controllerName") || "",
            conditionText(field(obj, "status", "conditions"), "Accepted")
        )
    }

    GatewayAPI.prototype.match = function(m) {
        var parts = []
        if (m.path) {
            parts.push(sprintf("%s %s", m.path.type || "PathPrefix", m.path.value || "/"))
        }
        if (m.method) {
            // HTTP method, or the gRPC service and method
            parts.push(typeof m.method == "string" ? m.method :
                [m.method.service, m.method.method].filter(function(p) { return p }).join("/"))
        }
        if (m.headers && m.headers.length) {
            parts.push(sprintf("%d headers", m.headers.length))
        }
        if (m.queryParams && m.queryParams.length) {
            parts.push(sprintf("%d query params", m.queryParams.length))
        }
        return parts.join(" ")
    }

    GatewayAPI.prototype.routeSummary = function(obj) {
        var summary = ""

        var hostnames = field(obj, "spec", "hostnames") || []
        if (hostnames.length) {
            summary += sprintf("[skyblue::b]Hostnames:[white::-] %s\n", hostnames.join(", "))
        }

        // Each gateway reports whether it accepted the route
        ;(field(obj, "status", "parents") || []).forEach(function(parent) {
            var ref = parent.parentRef || {}
            summary += sprintf(
                "[skyblue::b]Gateway %s:[white::-] accepted %s, refs resolved %s\n",
                (ref.namespace ? ref.namespace + "/" : "") + ref.name,
                conditionText(parent.conditions, "Accepted"),
                conditionText(parent.conditions, "ResolvedRefs")
            )
        })

        var rules = field(obj, "spec", "rules") || []
        summary += sprintf("[skyblue::b]Rules:[white::-] %d\n", rules.length)
        rules.forEach(function(rule) {
            var matches = (rule.matches || []).map(this.match).filter(function(m) { return m })
            var backends = (rule.backendRefs || []).map(function(ref) {
                var backend = ref.name
                if (ref.port) {
                    backend += ":" + ref.port
                }
                if (ref.weight != null && rule.backendRefs.length > 1) {
                    backend += sprintf(" (weight %d)", ref.weight)
                }
                return backend
            })
            summary += sprintf("  %s -> %s\n",
                matches.length ? matches.join(", ") : "all",
                backends.length ? backends.join(", ") : "no backends")
        }.bind(this))

        return summary
    }

    // Do nothing if the Gateway API isn't installed in the cluster
    var served
    try {
        served = kd.Client().Discovery().ServerResourcesForGroupVersion(group + "/v1").APIResources.map(function(r) {
            return r.Name
        })
    } catch (e) {
        log("The Gateway API is not installed, skipping its extension:", e)
        return
    }
    Object.keys(resources).forEach(function(kind) {
        if (served.indexOf(resources[kind].Resource) == -1) {
            delete resources[kind]
        }
    })

    var gatewayAPI = new GatewayAPI()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(gatewayAPI.onRouteSelected.bind(gatewayAPI))
    kd.RegisterActionOnObjectSelected(gatewayAPI.onGatewaySelected.bind(gatewayAPI))
    kd.RegisterActionOnObjectSelected(gatewayAPI.onServiceSelected.bind(gatewayAPI))

    // Gateways and routes are shown in the namespace tree, while the
    // cluster-scoped gateway classes are reachable through an action
    if (resources["Gateway"]) {
        kd.RegisterControllerOperator("Gateway", gatewayAPI.operator("Gateway", "Gateway", true, gatewayAPI.gatewayFactory.bind(gatewayAPI)))
        kd.RegisterObjectSummaryProvider("Gateway", gatewayAPI.gatewaySummary.bind(gatewayAPI))
    }
    if (resources["GatewayClass"]) {
        kd.RegisterActionOnObjectSelected(gatewayAPI.onGatewayClassSelected.bind(gatewayAPI))
        kd.RegisterControllerOperator("GatewayClass", gatewayAPI.operator("GatewayClass", "Gateway Class", false, null))
        kd.RegisterObjectSummaryProvider("GatewayClass", gatewayAPI.gatewayClassSummary.bind(gatewayAPI))
    }
    if (resources["HTTPRoute"]) {
        kd.RegisterControllerOperator("HTTPRoute", gatewayAPI.operator("HTTPRoute", "HTTP Route", true, gatewayAPI.routeFactory("HTTP Route")))
        kd.RegisterObjectSummaryProvider("HTTPRoute", gatewayAPI.routeSummary.bind(gatewayAPI))
    }
    if (resources["GRPCRoute"]) {
        kd.RegisterControllerOperator("GRPCRoute", gatewayAPI.operator("GRPCRoute", "GRPC Route", true, gatewayAPI.routeFactory("GRPC Route")))
        kd.RegisterObjectSummaryProvider("GRPCRoute", gatewayAPI.routeSummary.bind(gatewayAPI))
    }
})()
