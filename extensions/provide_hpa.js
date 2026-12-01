(function() {
    function HPA() {
    }

    HPA.prototype.controllerFactory = function(obj, podTree) {
        // Borrow the selector of the scaled controller, so that its pods are
        // shown under the autoscaler as well
        var selector = {}
        var ref = obj.Spec.ScaleTargetRef
        podTree.Controllers.forEach(function(controller) {
            if (objectType(controller) == ref.Kind && controller.GetObjectMeta().GetName() == ref.Name) {
                var ctrlSelector = controller.Selector()
                Object.keys(ctrlSelector).forEach(function(key) {
                    selector[key] = ctrlSelector[key]
                })
            }
        })
        return GenericCtrl(obj, "Horizontal Pod Autoscaler", selector, podTree)
    }

    HPA.prototype.list = function(c, ns, opts) {
        var list = c.AutoscalingV2().HorizontalPodAutoscalers(ns).List(ctx, opts)
        return function(tree) {
            controllers = []

            list.Items.forEach(function(item) {
                controllers.push(this.controllerFactory(ptr(item), tree))
            }.bind(this))

            return controllers
        }.bind(this)
    }

    HPA.prototype.watch = function(c, ns, opts) {
        return c.AutoscalingV2().HorizontalPodAutoscalers(ns).Watch(ctx, opts)
    }

    HPA.prototype.update = function(c, obj) {
        c.AutoscalingV2().HorizontalPodAutoscalers(obj.Namespace).Update(ctx, obj, {})
    }

    HPA.prototype.del = function(c, obj, opts) {
        c.AutoscalingV2().HorizontalPodAutoscalers(obj.Namespace).Delete(ctx, obj.Name, opts)
    }

    HPA.prototype.metricTarget = function(target) {
        if (!target) {
            return "?"
        }
        if (target.AverageUtilization != null) {
            return sprintf("%d%%", deref(target.AverageUtilization))
        }
        if (target.AverageValue != null) {
            return target.AverageValue.String()
        }
        if (target.Value != null) {
            return target.Value.String()
        }
        return "?"
    }

    HPA.prototype.metricName = function(spec) {
        switch (String(spec.Type)) {
        case "Resource":
            return spec.Resource.Name
        case "ContainerResource":
            return spec.ContainerResource.Container + "/" + spec.ContainerResource.Name
        case "Pods":
            return spec.Pods.Metric.Name
        case "Object":
            return spec.Object.Metric.Name
        case "External":
            return spec.External.Metric.Name
        }
        return spec.Type
    }

    HPA.prototype.metricSource = function(m) {
        switch (String(m.Type)) {
        case "Resource":
            return m.Resource
        case "ContainerResource":
            return m.ContainerResource
        case "Pods":
            return m.Pods
        case "Object":
            return m.Object
        case "External":
            return m.External
        }
        return null
    }

    HPA.prototype.summary = function(obj) {
        var ref = obj.Spec.ScaleTargetRef
        var summary = sprintf(
            "[skyblue::b]Target:[white::-] %s/%s\n" +
            "[skyblue::b]Replicas:[white::-] %d current, %d desired (min %d, max %d)\n",
            ref.Kind, ref.Name,
            obj.Status.CurrentReplicas, obj.Status.DesiredReplicas,
            obj.Spec.MinReplicas != null ? deref(obj.Spec.MinReplicas) : 1,
            obj.Spec.MaxReplicas
        )

        var current = obj.Status.CurrentMetrics || []
        ;(obj.Spec.Metrics || []).forEach(function(spec, i) {
            var source = this.metricSource(spec)
            var status = i < current.length ? this.metricSource(current[i]) : null
            summary += sprintf(
                "  %s: [white::b]%s[white::-] / %s\n",
                this.metricName(spec),
                status ? this.metricTarget(status.Current) : "<unknown>",
                source ? this.metricTarget(source.Target) : "?"
            )
        }.bind(this))

        if (obj.Status.LastScaleTime != null) {
            summary += sprintf("[skyblue::b]Last Scaled:[white::-] %s\n", obj.Status.LastScaleTime.Format("2006-01-02 15:04:05"))
        }

        ;(obj.Status.Conditions || []).forEach(function(cond) {
            if (cond.Status != "True" && cond.Type != "ScalingLimited") {
                summary += sprintf("[orange::b]%s:[white::-] %s\n", cond.Type, cond.Message)
            }
        })

        return summary
    }

    var hpa = new HPA()

    // Register callbacks that deal with object operation of a certain type
    kd.RegisterControllerOperator("HorizontalPodAutoscaler", {
        "Factory": hpa.controllerFactory.bind(hpa),
        "List": hpa.list.bind(hpa),
        "Watch": hpa.watch.bind(hpa),
        "Update": hpa.update.bind(hpa),
        "Delete": hpa.del.bind(hpa)
    })

    // Register callbacks that deal with object mutation of a certain type
    kd.RegisterObjectSummaryProvider("HorizontalPodAutoscaler", hpa.summary.bind(hpa))
})()
