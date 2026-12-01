package k8s

import (
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// Unstructured wraps an object returned by the dynamic client, such as a
// custom resource, so that it can be used as an ObjectMetaGetter.
type Unstructured struct {
	*unstructured.Unstructured
}

// NewUnstructured wraps the given unstructured object.
func NewUnstructured(o *unstructured.Unstructured) *Unstructured {
	return &Unstructured{o}
}

func (u *Unstructured) GetObjectMeta() meta.Object {
	return u.Unstructured
}

func (u *Unstructured) DeepCopy() *Unstructured {
	return &Unstructured{u.Unstructured.DeepCopy()}
}

// UnmarshalJSON allows unmarshaling into a zero Unstructured value, as done
// when updating an object.
func (u *Unstructured) UnmarshalJSON(b []byte) error {
	if u.Unstructured == nil {
		u.Unstructured = &unstructured.Unstructured{}
	}

	return u.Unstructured.UnmarshalJSON(b)
}

// ToObjectMetaGetter converts the given value to an ObjectMetaGetter,
// wrapping unstructured objects if necessary.
func ToObjectMetaGetter(o interface{}) (ObjectMetaGetter, bool) {
	switch v := o.(type) {
	case ObjectMetaGetter:
		return v, true
	case *unstructured.Unstructured:
		if v == nil {
			return nil, false
		}
		return NewUnstructured(v), true
	case unstructured.Unstructured:
		return NewUnstructured(&v), true
	}

	return nil, false
}
