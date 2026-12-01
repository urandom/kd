package k8s_test

import (
	"encoding/json"
	"testing"

	"github.com/urandom/kd/k8s"
	cv1 "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"sigs.k8s.io/yaml"
)

func newCertificate() *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "cert-manager.io/v1",
		"kind":       "Certificate",
		"metadata":   map[string]interface{}{"name": "web", "namespace": "ns1"},
		"spec":       map[string]interface{}{"secretName": "web-tls"},
	}}
}

func TestObjectType_Unstructured(t *testing.T) {
	cert := newCertificate()

	tests := []struct {
		name string
		obj  interface{}
		want string
	}{
		{name: "typed", obj: &cv1.Pod{}, want: "Pod"},
		{name: "raw unstructured", obj: cert, want: "Certificate"},
		{name: "wrapped", obj: k8s.NewUnstructured(cert), want: "Certificate"},
		{name: "controller", obj: k8s.NewGenericCtrl(k8s.NewUnstructured(cert), "Certificate", nil, k8s.PodTree{}), want: "Certificate"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := k8s.ObjectType(tt.obj); got != tt.want {
				t.Errorf("ObjectType() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestToObjectMetaGetter(t *testing.T) {
	cert := newCertificate()
	var nilCert *unstructured.Unstructured

	tests := []struct {
		name     string
		obj      interface{}
		wantName string
		wantOK   bool
	}{
		{name: "typed", obj: &cv1.Pod{ObjectMeta: meta.ObjectMeta{Name: "pod"}}, wantName: "pod", wantOK: true},
		{name: "pointer", obj: cert, wantName: "web", wantOK: true},
		{name: "value", obj: *cert, wantName: "web", wantOK: true},
		{name: "nil pointer", obj: nilCert},
		{name: "other", obj: "web"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := k8s.ToObjectMetaGetter(tt.obj)
			if ok != tt.wantOK {
				t.Fatalf("ToObjectMetaGetter() ok = %v, want %v", ok, tt.wantOK)
			}
			if ok && got.GetObjectMeta().GetName() != tt.wantName {
				t.Errorf("ToObjectMetaGetter() name = %v, want %v", got.GetObjectMeta().GetName(), tt.wantName)
			}
		})
	}
}

func TestUnstructured_JSON(t *testing.T) {
	orig := k8s.NewUnstructured(newCertificate())

	data, err := json.Marshal(orig)
	if err != nil {
		t.Fatal(err)
	}

	// Updating an object unmarshals into a zero value of its type
	var update k8s.Unstructured
	if err := json.Unmarshal(data, &update); err != nil {
		t.Fatal(err)
	}

	if update.GetName() != "web" || update.GetKind() != "Certificate" {
		t.Errorf("unmarshaled %s/%s, want Certificate/web", update.GetKind(), update.GetName())
	}
	if secret, _, _ := unstructured.NestedString(update.Object, "spec", "secretName"); secret != "web-tls" {
		t.Errorf("spec.secretName = %q, want web-tls", secret)
	}

	// The details view and the editor show objects as YAML
	y, err := yaml.Marshal(orig)
	if err != nil {
		t.Fatal(err)
	}
	if want := "apiVersion: cert-manager.io/v1\nkind: Certificate\nmetadata:\n  name: web\n  namespace: ns1\nspec:\n  secretName: web-tls\n"; string(y) != want {
		t.Errorf("yaml.Marshal() = %q, want %q", y, want)
	}

	cp := orig.DeepCopy()
	cp.SetName("other")
	if orig.GetName() != "web" {
		t.Errorf("DeepCopy() shares data with the original")
	}
}
