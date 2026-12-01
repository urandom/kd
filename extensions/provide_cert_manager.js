(function() {
    var group = "cert-manager.io"
    var acmeGroup = "acme.cert-manager.io"

    var resources = {
        "Certificate": gvr(group, "v1", "certificates"),
        "CertificateRequest": gvr(group, "v1", "certificaterequests"),
        "Issuer": gvr(group, "v1", "issuers"),
        "ClusterIssuer": gvr(group, "v1", "clusterissuers"),
        "Order": gvr(acmeGroup, "v1", "orders"),
        "Challenge": gvr(acmeGroup, "v1", "challenges")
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

        var color = ready.status == "True" ? "white" : "orange"
        var line = sprintf("[skyblue::b]Ready:[%s::-] %s", color, ready.status)
        if (ready.status != "True" && ready.message) {
            line += sprintf(" (%s)", ready.message)
        }
        return line + "[white::-]\n"
    }

    function client(kind, ns) {
        var c = kd.Client().Dynamic().Resource(resources[kind])
        return ns === undefined ? c : c.Namespace(ns)
    }

    function isOwnedBy(item, uid) {
        return (field(item, "metadata", "ownerReferences") || []).some(function(ref) {
            return ref.uid == uid
        })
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

    function name(item) {
        return field(item, "metadata", "name")
    }

    function CertManager() {
    }

    CertManager.prototype.operator = function(kind, category, namespaced, listed) {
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

    CertManager.prototype.onObjectSelected = function(obj) {
        switch (String(objectType(obj))) {
        case "CertificateRequest":
            return this.ownedAction(obj, "Order", "Orders")
        case "Order":
            return this.ownedAction(obj, "Challenge", "Challenges")
        case "Secret":
            return this.secretAction(obj)
        }

        return null
    }

    CertManager.prototype.onCertificateSecret = function(obj) {
        var secretName = objectType(obj) == "Certificate" && field(obj, "spec", "secretName")
        if (!secretName) {
            return null
        }

        var ns = obj.GetNamespace()

        return {"Label": "Secret", "Callback": function() {
            kd.Display(kd.Client().CoreV1().Secrets(ns).Get(ctx, secretName, {}))
        }}
    }

    CertManager.prototype.onCertificateIssuer = function(obj) {
        var issuerRef = objectType(obj) == "Certificate" && field(obj, "spec", "issuerRef")
        if (!issuerRef || !issuerRef.name) {
            return null
        }

        var ns = obj.GetNamespace()
        var kind = issuerRef.kind == "ClusterIssuer" ? "ClusterIssuer" : "Issuer"

        return {"Label": kind == "ClusterIssuer" ? "Cluster Issuer" : "Issuer", "Callback": function() {
            if (issuerRef.group && issuerRef.group != group) {
                kd.Display(sprintf("Issuer %s is an external %s %s", issuerRef.name, issuerRef.group, issuerRef.kind))
            } else if (kind == "ClusterIssuer") {
                kd.Display(client(kind).Get(ctx, issuerRef.name, {}))
            } else {
                kd.Display(client(kind, ns).Get(ctx, issuerRef.name, {}))
            }
        }}
    }

    CertManager.prototype.onCertificateRequests = function(obj) {
        if (objectType(obj) != "Certificate") {
            return null
        }

        var ns = obj.GetNamespace()
        var uid = obj.GetUID()
        var revision = function(item) {
            return field(item, "metadata", "annotations", "cert-manager.io/certificate-revision") || "?"
        }

        return {"Label": "Certificate requests", "Callback": function() {
            var requests = client("CertificateRequest", ns).List(ctx, {}).Items.filter(function(item) {
                return isOwnedBy(item, uid)
            })
            pickAndDisplay("Certificate requests", requests, function(item) {
                var ready = condition(item, "Ready")
                return sprintf("Revision %s: %s (%s)", revision(item), name(item),
                    ready ? (ready.reason || ready.status) : "Pending")
            })
        }}
    }

    // Lists the objects of the given kind owned by the selected one, following
    // the ACME issuance chain of certificate request -> order -> challenge
    CertManager.prototype.ownedAction = function(obj, kind, title) {
        var ns = obj.GetNamespace()
        var uid = obj.GetUID()

        return {"Label": title, "Callback": function() {
            var items = client(kind, ns).List(ctx, {}).Items.filter(function(item) {
                return isOwnedBy(item, uid)
            })
            pickAndDisplay(title, items, function(item) {
                return sprintf("%s (%s)", name(item), field(item, "status", "state") || "pending")
            })
        }}
    }

    CertManager.prototype.secretAction = function(obj) {
        var certName = (obj.Annotations || {})["cert-manager.io/certificate-name"]
        if (!certName) {
            return null
        }

        var ns = obj.Namespace

        return {"Label": "Certificate", "Callback": function() {
            kd.Display(client("Certificate", ns).Get(ctx, certName, {}))
        }}
    }

    CertManager.prototype.certificateSummary = function(obj) {
        var issuerRef = field(obj, "spec", "issuerRef") || {}
        var summary = readyLine(obj) + sprintf(
            "[skyblue::b]Secret:[white::-] %s\n" +
            "[skyblue::b]Issuer:[white::-] %s/%s\n",
            field(obj, "spec", "secretName") || "",
            issuerRef.kind || "Issuer", issuerRef.name || ""
        )

        var names = (field(obj, "spec", "dnsNames") || []).concat(
            field(obj, "spec", "ipAddresses") || [],
            field(obj, "spec", "uris") || []
        )
        var commonName = field(obj, "spec", "commonName")
        if (commonName) {
            summary += sprintf("[skyblue::b]Common Name:[white::-] %s\n", commonName)
        }
        if (names.length) {
            summary += sprintf("[skyblue::b]Names:[white::-] %s\n", names.join(", "))
        }

        var times = [
            ["Not Before", "notBefore"],
            ["Not After", "notAfter"],
            ["Renewal", "renewalTime"]
        ]
        times.forEach(function(t) {
            var v = field(obj, "status", t[1])
            if (v) {
                summary += sprintf("[skyblue::b]%s:[white::-] %s\n", t[0], v)
            }
        })

        var issuing = condition(obj, "Issuing")
        if (issuing && issuing.status == "True") {
            summary += sprintf("[orange::b]Issuing:[white::-] %s\n", issuing.message || issuing.reason)
        }
        var failures = field(obj, "status", "failedIssuanceAttempts")
        if (failures) {
            summary += sprintf("[orange::b]Failed Attempts:[white::-] %d (last %s)\n", failures, field(obj, "status", "lastFailureTime") || "?")
        }

        return summary
    }

    CertManager.prototype.issuerSummary = function(obj) {
        var spec = field(obj, "spec") || {}
        var types = Object.keys(spec).filter(function(key) {
            return ["acme", "ca", "selfSigned", "vault", "venafi"].indexOf(key) != -1
        })
        var summary = readyLine(obj) + sprintf("[skyblue::b]Type:[white::-] %s\n", types.join(", ") || "unknown")

        if (spec.acme) {
            summary += sprintf("[skyblue::b]ACME Server:[white::-] %s\n", spec.acme.server || "")
            if (spec.acme.email) {
                summary += sprintf("[skyblue::b]Email:[white::-] %s\n", spec.acme.email)
            }
            var solvers = (spec.acme.solvers || []).map(function(solver) {
                return Object.keys(solver).filter(function(key) {
                    return key != "selector"
                }).join("+")
            })
            if (solvers.length) {
                summary += sprintf("[skyblue::b]Solvers:[white::-] %s\n", solvers.join(", "))
            }
        } else if (spec.ca) {
            summary += sprintf("[skyblue::b]CA Secret:[white::-] %s\n", spec.ca.secretName || "")
        } else if (spec.vault) {
            summary += sprintf("[skyblue::b]Vault:[white::-] %s %s\n", spec.vault.server || "", spec.vault.path || "")
        }

        return summary
    }

    CertManager.prototype.requestSummary = function(obj) {
        var issuerRef = field(obj, "spec", "issuerRef") || {}
        var summary = readyLine(obj) + sprintf(
            "[skyblue::b]Issuer:[white::-] %s/%s\n",
            issuerRef.kind || "Issuer", issuerRef.name || ""
        )

        ;["Approved", "Denied", "InvalidRequest"].forEach(function(type) {
            var cond = condition(obj, type)
            if (cond && cond.status == "True") {
                summary += sprintf("[skyblue::b]%s:[white::-] %s\n", type, cond.message || cond.reason || "")
            }
        })

        return summary
    }

    CertManager.prototype.acmeSummary = function(obj) {
        var summary = sprintf("[skyblue::b]State:[white::-] %s\n", field(obj, "status", "state") || "pending")

        var reason = field(obj, "status", "reason")
        if (reason) {
            summary += sprintf("[orange::b]Reason:[white::-] %s\n", reason)
        }

        var dnsName = field(obj, "spec", "dnsName")
        if (dnsName) {
            summary += sprintf(
                "[skyblue::b]Domain:[white::-] %s\n" +
                "[skyblue::b]Type:[white::-] %s\n" +
                "[skyblue::b]Presented:[white::-] %t\n",
                dnsName, field(obj, "spec", "type") || "", !!field(obj, "status", "presented")
            )
        }

        var url = field(obj, "status", "url") || field(obj, "spec", "url")
        if (url) {
            summary += sprintf("[skyblue::b]URL:[white::-] %s\n", url)
        }

        return summary
    }

    // Do nothing if cert-manager isn't installed in the cluster
    try {
        kd.Client().Discovery().ServerResourcesForGroupVersion(group + "/v1")
    } catch (e) {
        log("cert-manager is not installed, skipping its extension:", e)
        return
    }

    var certManager = new CertManager()

    // Callback for when an object is selected in the tree
    // Return null if no action is to be taken.
    // Return ["Action name", callback] otherwise.
    kd.RegisterActionOnObjectSelected(certManager.onObjectSelected.bind(certManager))
    kd.RegisterActionOnObjectSelected(certManager.onCertificateSecret.bind(certManager))
    kd.RegisterActionOnObjectSelected(certManager.onCertificateIssuer.bind(certManager))
    kd.RegisterActionOnObjectSelected(certManager.onCertificateRequests.bind(certManager))

    // Certificates and issuers are shown in the namespace tree, the rest are
    // reachable through actions
    kd.RegisterControllerOperator("Certificate", certManager.operator("Certificate", "Certificate", true, true))
    kd.RegisterControllerOperator("Issuer", certManager.operator("Issuer", "Issuer", true, true))
    kd.RegisterControllerOperator("ClusterIssuer", certManager.operator("ClusterIssuer", "Cluster Issuer", false, false))
    kd.RegisterControllerOperator("CertificateRequest", certManager.operator("CertificateRequest", "Certificate Request", true, false))
    kd.RegisterControllerOperator("Order", certManager.operator("Order", "Order", true, false))
    kd.RegisterControllerOperator("Challenge", certManager.operator("Challenge", "Challenge", true, false))

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("Certificate", certManager.certificateSummary.bind(certManager))
    kd.RegisterObjectSummaryProvider("Issuer", certManager.issuerSummary.bind(certManager))
    kd.RegisterObjectSummaryProvider("ClusterIssuer", certManager.issuerSummary.bind(certManager))
    kd.RegisterObjectSummaryProvider("CertificateRequest", certManager.requestSummary.bind(certManager))
    kd.RegisterObjectSummaryProvider("Order", certManager.acmeSummary.bind(certManager))
    kd.RegisterObjectSummaryProvider("Challenge", certManager.acmeSummary.bind(certManager))
})()
