(function() {
    function Quota() {
    }

    Quota.prototype.quotaFactory = function(obj, podTree) {
        return GenericCtrl(obj, "Resource Quota", {}, podTree)
    }

    Quota.prototype.quotaList = function(c, ns, opts) {
        var list = c.CoreV1().ResourceQuotas(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.quotaFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    Quota.prototype.quotaWatch = function(c, ns, opts) {
        return c.CoreV1().ResourceQuotas(ns).Watch(ctx, opts)
    }

    Quota.prototype.quotaUpdate = function(c, obj) {
        c.CoreV1().ResourceQuotas(obj.Namespace).Update(ctx, obj, {})
    }

    Quota.prototype.quotaDel = function(c, obj, opts) {
        c.CoreV1().ResourceQuotas(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    Quota.prototype.quotaSummary = function(obj) {
        // ResourceList only exposes its Go methods, so convert it to a plain
        // map of resource names to quantities
        var hard = quantities(obj.Status.Hard)
        var used = quantities(obj.Status.Used)
        var names = Object.keys(hard).sort()

        var summary = sprintf("[skyblue::b]Resources:[white::-] %d\n", names.length)
        names.forEach(function(name) {
            summary += sprintf("  %s: [white::b]%s[white::-] / %s\n", name, used[name] || "0", hard[name])
        })

        var scopes = obj.Spec.Scopes || []
        if (scopes.length) {
            summary += sprintf("[skyblue::b]Scopes:[white::-] %s\n", scopes.join(", "))
        }

        return summary
    }

    Quota.prototype.limitFactory = function(obj, podTree) {
        return GenericCtrl(obj, "Limit Range", {}, podTree)
    }

    Quota.prototype.limitList = function(c, ns, opts) {
        var list = c.CoreV1().LimitRanges(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.limitFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    Quota.prototype.limitWatch = function(c, ns, opts) {
        return c.CoreV1().LimitRanges(ns).Watch(ctx, opts)
    }

    Quota.prototype.limitUpdate = function(c, obj) {
        c.CoreV1().LimitRanges(obj.Namespace).Update(ctx, obj, {})
    }

    Quota.prototype.limitDel = function(c, obj, opts) {
        c.CoreV1().LimitRanges(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    Quota.prototype.resources = function(list) {
        var q = quantities(list)
        return Object.keys(q).sort().map(function(name) {
            return name + " " + q[name]
        }).join(", ")
    }

    Quota.prototype.limitSummary = function(obj) {
        var summary = ""

        ;(obj.Spec.Limits || []).forEach(function(limit) {
            summary += sprintf("[skyblue::b]%s:[white::-]\n", limit.Type)
            var fields = [
                ["Default Request", limit.DefaultRequest],
                ["Default Limit", limit.Default],
                ["Min", limit.Min],
                ["Max", limit.Max],
                ["Max Limit/Request Ratio", limit.MaxLimitRequestRatio]
            ]
            fields.forEach(function(field) {
                var res = this.resources(field[1])
                if (res) {
                    summary += sprintf("  %s: %s\n", field[0], res)
                }
            }.bind(this))
        }.bind(this))

        return summary
    }

    var quota = new Quota()

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("ResourceQuota", {
        "Factory": quota.quotaFactory.bind(quota),
        "List": quota.quotaList.bind(quota),
        "Watch": quota.quotaWatch.bind(quota),
        "Update": quota.quotaUpdate.bind(quota),
        "Delete": quota.quotaDel.bind(quota)
    })

    kd.RegisterControllerOperator("LimitRange", {
        "Factory": quota.limitFactory.bind(quota),
        "List": quota.limitList.bind(quota),
        "Watch": quota.limitWatch.bind(quota),
        "Update": quota.limitUpdate.bind(quota),
        "Delete": quota.limitDel.bind(quota)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("ResourceQuota", quota.quotaSummary.bind(quota))
    kd.RegisterObjectSummaryProvider("LimitRange", quota.limitSummary.bind(quota))
})()
