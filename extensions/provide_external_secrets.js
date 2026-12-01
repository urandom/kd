(function() {
    var group = "external-secrets.io"
    var resources = {}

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

    function condition(obj, type) {
        var found = null
        ;(field(obj, "status", "conditions") || []).forEach(function(cond) {
            if (cond.type == type) {
                found = cond
            }
        })
        return found
    }

    function readyLine(obj) {
        var ready = condition(obj, "Ready")
        if (!ready) {
            return "[skyblue::b]Ready:[white::-] Unknown\n"
        }
        if (ready.status == "True") {
            return "[skyblue::b]Ready:[white::-] True\n"
        }
        return sprintf("[skyblue::b]Ready:[orange::-] %s (%s)[white::-]\n", ready.status, ready.message || ready.reason || "")
    }

    function client(kind, ns) {
        var c = kd.Client().Dynamic().Resource(resources[kind])
        return ns === undefined ? c : c.Namespace(ns)
    }

    function name(item) {
        return field(item, "metadata", "name")
    }

    // The secret an external secret writes to defaults to its own name
    function targetName(obj) {
        return field(obj, "spec", "target", "name") || field(obj, "metadata", "name")
    }

    function storeRef(obj) {
        var ref = field(obj, "spec", "secretStoreRef") || {}
        return {"kind": ref.kind || "SecretStore", "name": ref.name}
    }

    // The provider of a store is the single key of its provider spec
    function providerOf(obj) {
        return Object.keys(field(obj, "spec", "provider") || {}).join(", ") || "unknown"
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

    function ExternalSecrets() {
    }

    ExternalSecrets.prototype.operator = function(kind, category, namespaced, listed) {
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

        if (listed) {
            var factory = function(obj, podTree) {
                return GenericCtrl(obj, category, {}, podTree)
            }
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

    ExternalSecrets.prototype.onTargetSecret = function(obj) {
        if (objectType(obj) != "ExternalSecret") {
            return null
        }

        var ns = obj.GetNamespace()
        var secret = targetName(obj)

        return {"Label": "Secret", "Callback": function() {
            kd.Display(kd.Client().CoreV1().Secrets(ns).Get(ctx, secret, {}))
        }}
    }

    ExternalSecrets.prototype.onStore = function(obj) {
        if (objectType(obj) != "ExternalSecret") {
            return null
        }

        var ns = obj.GetNamespace()
        var ref = storeRef(obj)
        if (!ref.name || !resources[ref.kind]) {
            return null
        }

        return {"Label": ref.kind == "ClusterSecretStore" ? "Cluster Secret Store" : "Secret Store", "Callback": function() {
            if (ref.kind == "ClusterSecretStore") {
                kd.Display(client(ref.kind).Get(ctx, ref.name, {}))
            } else {
                kd.Display(client(ref.kind, ns).Get(ctx, ref.name, {}))
            }
        }}
    }

    ExternalSecrets.prototype.onSecretSelected = function(obj) {
        if (objectType(obj) != "Secret") {
            return null
        }

        // Secrets created by an external secret are owned by it, unless its
        // creation policy is set otherwise
        var owner = null
        ;(obj.OwnerReferences || []).forEach(function(ref) {
            if (ref.Kind == "ExternalSecret" && ref.APIVersion.indexOf(group + "/") == 0) {
                owner = ref.Name
            }
        })
        if (!owner) {
            return null
        }

        var ns = obj.Namespace

        return {"Label": "External Secret", "Callback": function() {
            kd.Display(client("ExternalSecret", ns).Get(ctx, owner, {}))
        }}
    }

    ExternalSecrets.prototype.onStoreSelected = function(obj) {
        var kind = String(objectType(obj))
        if (kind != "SecretStore" && kind != "ClusterSecretStore") {
            return null
        }

        var ns = obj.GetNamespace()
        var storeName = obj.GetName()

        return {"Label": "External secrets", "Callback": function() {
            // Cluster secret stores can be used from any namespace
            var items = client("ExternalSecret", kind == "SecretStore" ? ns : "").List(ctx, {}).Items.filter(function(item) {
                var ref = storeRef(item)
                return ref.kind == kind && ref.name == storeName
            })
            pickAndDisplay("External secrets", items, function(item) {
                return field(item, "metadata", "namespace") + "/" + name(item)
            })
        }}
    }

    ExternalSecrets.prototype.externalSecretSummary = function(obj) {
        var ref = storeRef(obj)
        var data = field(obj, "spec", "data") || []
        var dataFrom = field(obj, "spec", "dataFrom") || []

        var summary = readyLine(obj) + sprintf(
            "[skyblue::b]Store:[white::-] %s/%s\n" +
            "[skyblue::b]Target Secret:[white::-] %s (%s)\n" +
            "[skyblue::b]Data:[white::-] %d keys, %d sources\n" +
            "[skyblue::b]Refresh Interval:[white::-] %s\n",
            ref.kind, ref.name || "",
            targetName(obj), field(obj, "spec", "target", "creationPolicy") || "Owner",
            data.length, dataFrom.length,
            field(obj, "spec", "refreshInterval") || "1h"
        )

        var refreshed = field(obj, "status", "refreshTime")
        if (refreshed) {
            summary += sprintf("[skyblue::b]Last Refresh:[white::-] %s\n", refreshed)
        }

        return summary
    }

    ExternalSecrets.prototype.storeSummary = function(obj) {
        var summary = readyLine(obj) + sprintf("[skyblue::b]Provider:[white::-] %s\n", providerOf(obj))

        var capabilities = field(obj, "status", "capabilities")
        if (capabilities) {
            summary += sprintf("[skyblue::b]Capabilities:[white::-] %s\n", capabilities)
        }

        var conditions = field(obj, "spec", "conditions") || []
        if (conditions.length) {
            var namespaces = []
            conditions.forEach(function(cond) {
                namespaces = namespaces.concat(cond.namespaces || [])
            })
            summary += sprintf("[skyblue::b]Namespaces:[white::-] %s\n",
                namespaces.length ? namespaces.join(", ") : "by selector")
        }

        return summary
    }

    // Use the newest version the cluster serves, doing nothing if external
    // secrets aren't installed
    var version = null
    var served = []
    ;["v1", "v1beta1"].some(function(v) {
        try {
            served = kd.Client().Discovery().ServerResourcesForGroupVersion(group + "/" + v).APIResources.map(function(r) {
                return r.Name
            })
            version = v
            return true
        } catch (e) {
            return false
        }
    })
    if (!version) {
        log("External secrets are not installed, skipping their extension")
        return
    }

    var plural = {
        "ExternalSecret": "externalsecrets",
        "SecretStore": "secretstores",
        "ClusterSecretStore": "clustersecretstores"
    }
    Object.keys(plural).forEach(function(kind) {
        if (served.indexOf(plural[kind]) != -1) {
            resources[kind] = gvr(group, version, plural[kind])
        }
    })

    var externalSecrets = new ExternalSecrets()

    // External secrets and secret stores are shown in the namespace tree,
    // while the cluster-scoped secret stores are reachable through actions
    if (resources["ExternalSecret"]) {
        kd.RegisterActionOnObjectSelected(externalSecrets.onTargetSecret.bind(externalSecrets))
        kd.RegisterActionOnObjectSelected(externalSecrets.onStore.bind(externalSecrets))
        kd.RegisterActionOnObjectSelected(externalSecrets.onSecretSelected.bind(externalSecrets))
        kd.RegisterActionOnObjectSelected(externalSecrets.onStoreSelected.bind(externalSecrets))
        kd.RegisterControllerOperator("ExternalSecret", externalSecrets.operator("ExternalSecret", "External Secret", true, true))
        kd.RegisterObjectSummaryProvider("ExternalSecret", externalSecrets.externalSecretSummary.bind(externalSecrets))
    }
    if (resources["SecretStore"]) {
        kd.RegisterControllerOperator("SecretStore", externalSecrets.operator("SecretStore", "Secret Store", true, true))
        kd.RegisterObjectSummaryProvider("SecretStore", externalSecrets.storeSummary.bind(externalSecrets))
    }
    if (resources["ClusterSecretStore"]) {
        kd.RegisterControllerOperator("ClusterSecretStore", externalSecrets.operator("ClusterSecretStore", "Cluster Secret Store", false, false))
        kd.RegisterObjectSummaryProvider("ClusterSecretStore", externalSecrets.storeSummary.bind(externalSecrets))
    }
})()
