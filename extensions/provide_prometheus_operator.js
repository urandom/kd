(function() {
    var group = "monitoring.coreos.com"

    var resources = {
        "ServiceMonitor": gvr(group, "v1", "servicemonitors"),
        "PodMonitor": gvr(group, "v1", "podmonitors"),
        "PrometheusRule": gvr(group, "v1", "prometheusrules")
    }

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

    function client(kind, ns) {
        return kd.Client().Dynamic().Resource(resources[kind]).Namespace(ns)
    }

    function name(item) {
        return field(item, "metadata", "name")
    }

    function namespace(item) {
        return field(item, "metadata", "namespace")
    }

    // Copies Go labels into a plain object
    function labelsOf(labels) {
        var copy = {}
        Object.keys(labels || {}).forEach(function(key) {
            copy[key] = labels[key]
        })
        return copy
    }

    // Reports whether the unstructured label selector matches the labels,
    // including its match expressions. An empty selector matches everything.
    function selects(selector, labels) {
        selector = selector || {}
        var matchLabels = selector.matchLabels || {}
        var matched = Object.keys(matchLabels).every(function(key) {
            return labels[key] == matchLabels[key]
        })

        return matched && (selector.matchExpressions || []).every(function(expr) {
            var has = labels.hasOwnProperty(expr.key)
            var values = expr.values || []
            switch (String(expr.operator)) {
            case "In":
                return has && values.indexOf(labels[expr.key]) != -1
            case "NotIn":
                return !has || values.indexOf(labels[expr.key]) == -1
            case "Exists":
                return has
            case "DoesNotExist":
                return !has
            }
            return false
        })
    }

    function selectorString(selector) {
        selector = selector || {}
        var parts = Object.keys(selector.matchLabels || {}).map(function(key) {
            return key + "=" + selector.matchLabels[key]
        })
        ;(selector.matchExpressions || []).forEach(function(expr) {
            parts.push(sprintf("%s %s (%s)", expr.key, expr.operator, (expr.values || []).join(",")))
        })

        return parts.length ? parts.join(", ") : "all"
    }

    // Reports whether the monitor looks for targets in the given namespace.
    // Without a namespace selector, only its own namespace is used.
    function watchesNamespace(monitor, ns) {
        var nsSelector = field(monitor, "spec", "namespaceSelector") || {}
        if (nsSelector.any) {
            return true
        }
        if (nsSelector.matchNames && nsSelector.matchNames.length) {
            return nsSelector.matchNames.indexOf(ns) != -1
        }
        return namespace(monitor) == ns
    }

    function namespacesString(monitor) {
        var nsSelector = field(monitor, "spec", "namespaceSelector") || {}
        if (nsSelector.any) {
            return "all"
        }
        if (nsSelector.matchNames && nsSelector.matchNames.length) {
            return nsSelector.matchNames.join(", ")
        }
        return namespace(monitor)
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

    function PrometheusOperator() {
    }

    PrometheusOperator.prototype.operator = function(kind, factory) {
        return {
            "Factory": factory,
            "List": function(c, ns, opts) {
                var list = c.Dynamic().Resource(resources[kind]).Namespace(ns).List(ctx, opts)
                return function(tree) {
                    return list.Items.map(function(item) {
                        return factory(item, tree)
                    })
                }
            },
            "Watch": function(c, ns, opts) {
                return c.Dynamic().Resource(resources[kind]).Namespace(ns).Watch(ctx, opts)
            },
            "Update": function(c, obj) {
                c.Dynamic().Resource(resources[kind]).Namespace(obj.GetNamespace()).Update(ctx, obj.Unstructured, {})
            },
            "Delete": function(c, obj, opts) {
                c.Dynamic().Resource(resources[kind]).Namespace(obj.GetNamespace()).Delete(ctx, obj.GetName(), opts)
            }
        }
    }

    PrometheusOperator.prototype.serviceMonitorFactory = function(obj, podTree) {
        // The monitor selects services. A tree entry can only have one
        // selector, so pods are shown only when a single service is matched.
        var services = podTree.Controllers.filter(function(controller) {
            var meta = controller.GetObjectMeta()
            return controller.Category() == "Service" &&
                watchesNamespace(obj, meta.GetNamespace()) &&
                selects(field(obj, "spec", "selector"), labelsOf(meta.GetLabels()))
        })

        var selector = services.length == 1 ? services[0].Selector() : {}
        return GenericCtrl(obj, "Service Monitor", selector, podTree)
    }

    PrometheusOperator.prototype.podMonitorFactory = function(obj, podTree) {
        // Only match labels are supported by the tree
        var selector = field(obj, "spec", "selector", "matchLabels") || {}
        return GenericCtrl(obj, "Pod Monitor", selector, podTree)
    }

    PrometheusOperator.prototype.ruleFactory = function(obj, podTree) {
        return GenericCtrl(obj, "Prometheus Rule", {}, podTree)
    }

    // Lists the monitors of the given kind that select an object with the
    // labels in the namespace
    PrometheusOperator.prototype.monitorsFor = function(kind, ns, labels) {
        if (!resources[kind]) {
            return []
        }

        return client(kind, "").List(ctx, {}).Items.filter(function(monitor) {
            return watchesNamespace(monitor, ns) && selects(field(monitor, "spec", "selector"), labels)
        })
    }

    PrometheusOperator.prototype.displayMonitors = function(monitors) {
        pickAndDisplay("Monitors", monitors, function(item) {
            return sprintf("%s %s/%s", field(item, "kind"), namespace(item), name(item))
        })
    }

    PrometheusOperator.prototype.onPodSelected = function(obj) {
        if (objectType(obj) != "Pod") {
            return null
        }

        var ns = obj.Namespace
        var labels = labelsOf(obj.Labels)

        return {"Label": "Monitors", "Callback": function() {
            var monitors = this.monitorsFor("PodMonitor", ns, labels)

            // Service monitors scrape the pod through the services that
            // select it
            kd.Client().CoreV1().Services(ns).List(ctx, {}).Items.forEach(function(svc) {
                var selector = labelsOf(svc.Spec.Selector)
                if (!Object.keys(selector).length) {
                    return
                }
                var selected = Object.keys(selector).every(function(key) {
                    return labels[key] == selector[key]
                })
                if (selected) {
                    this.monitorsFor("ServiceMonitor", ns, labelsOf(svc.Labels)).forEach(function(monitor) {
                        monitors.push(monitor)
                    })
                }
            }.bind(this))

            this.displayMonitors(monitors)
        }.bind(this)}
    }

    PrometheusOperator.prototype.onServiceSelected = function(obj) {
        if (objectType(obj) != "Service") {
            return null
        }

        var ns = obj.Namespace
        var labels = labelsOf(obj.Labels)

        return {"Label": "Service monitors", "Callback": function() {
            this.displayMonitors(this.monitorsFor("ServiceMonitor", ns, labels))
        }.bind(this)}
    }

    PrometheusOperator.prototype.endpoints = function(endpoints) {
        return (endpoints || []).map(function(ep) {
            var target = ep.port || (ep.targetPort != null ? String(ep.targetPort) : "?")
            var line = sprintf("  %s: %s %s", target, ep.scheme || "http", ep.path || "/metrics")
            if (ep.interval) {
                line += " every " + ep.interval
            }
            return line + "\n"
        }).join("")
    }

    PrometheusOperator.prototype.serviceMonitorSummary = function(obj) {
        var endpoints = field(obj, "spec", "endpoints") || []
        return sprintf(
            "[skyblue::b]Service Selector:[white::-] %s\n" +
            "[skyblue::b]Namespaces:[white::-] %s\n" +
            "[skyblue::b]Endpoints:[white::-] %d\n",
            selectorString(field(obj, "spec", "selector")),
            namespacesString(obj),
            endpoints.length
        ) + this.endpoints(endpoints)
    }

    PrometheusOperator.prototype.podMonitorSummary = function(obj) {
        var endpoints = field(obj, "spec", "podMetricsEndpoints") || []
        return sprintf(
            "[skyblue::b]Pod Selector:[white::-] %s\n" +
            "[skyblue::b]Namespaces:[white::-] %s\n" +
            "[skyblue::b]Endpoints:[white::-] %d\n",
            selectorString(field(obj, "spec", "selector")),
            namespacesString(obj),
            endpoints.length
        ) + this.endpoints(endpoints)
    }

    PrometheusOperator.prototype.ruleSummary = function(obj) {
        var groups = field(obj, "spec", "groups") || []
        var alerts = 0
        var records = 0
        var summary = ""

        groups.forEach(function(g) {
            var rules = g.rules || []
            summary += sprintf("[skyblue::b]%s:[white::-] %d rules\n", g.name, rules.length)
            rules.forEach(function(rule) {
                if (rule.alert) {
                    alerts++
                    var severity = (rule.labels || {}).severity
                    summary += sprintf("  alert [white::b]%s[white::-]%s%s\n",
                        rule.alert,
                        severity ? " " + severity : "",
                        rule["for"] ? " for " + rule["for"] : "")
                } else if (rule.record) {
                    records++
                    summary += sprintf("  record %s\n", rule.record)
                }
            })
        })

        return sprintf(
            "[skyblue::b]Groups:[white::-] %d, %d alerts, %d recording rules\n",
            groups.length, alerts, records
        ) + summary
    }

    // Do nothing if the Prometheus operator isn't installed in the cluster
    var served
    try {
        served = kd.Client().Discovery().ServerResourcesForGroupVersion(group + "/v1").APIResources.map(function(r) {
            return r.Name
        })
    } catch (e) {
        log("The Prometheus operator is not installed, skipping its extension:", e)
        return
    }
    Object.keys(resources).forEach(function(kind) {
        if (served.indexOf(resources[kind].Resource) == -1) {
            delete resources[kind]
        }
    })

    var prometheus = new PrometheusOperator()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(prometheus.onPodSelected.bind(prometheus))

    // Register callbacks that deal with object operation of a certain type
    if (resources["ServiceMonitor"]) {
        kd.RegisterActionOnObjectSelected(prometheus.onServiceSelected.bind(prometheus))
        kd.RegisterControllerOperator("ServiceMonitor", prometheus.operator("ServiceMonitor", prometheus.serviceMonitorFactory.bind(prometheus)))
        kd.RegisterObjectSummaryProvider("ServiceMonitor", prometheus.serviceMonitorSummary.bind(prometheus))
    }
    if (resources["PodMonitor"]) {
        kd.RegisterControllerOperator("PodMonitor", prometheus.operator("PodMonitor", prometheus.podMonitorFactory.bind(prometheus)))
        kd.RegisterObjectSummaryProvider("PodMonitor", prometheus.podMonitorSummary.bind(prometheus))
    }
    if (resources["PrometheusRule"]) {
        kd.RegisterControllerOperator("PrometheusRule", prometheus.operator("PrometheusRule", prometheus.ruleFactory.bind(prometheus)))
        kd.RegisterObjectSummaryProvider("PrometheusRule", prometheus.ruleSummary.bind(prometheus))
    }
})()
