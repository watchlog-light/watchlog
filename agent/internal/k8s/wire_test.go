// SPDX-License-Identifier: AGPL-3.0-only

package k8s

import (
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/serializer"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/watchlog-light/watchlog/agent/internal/k8s/wire"
)

// What the cache gets has to be the same as when client-go's own types were read and trimmed
// (ADR-343): for the kind cluster's objects, and for objects with every field filled in.

var wireCodecs = serializer.NewCodecFactory(wire.NewScheme())

func codec(codecs serializer.CodecFactory, media string) runtime.Serializer {
	info, _ := runtime.SerializerInfoForMediaType(codecs.SupportedMediaTypes(), media)
	return info.Serializer
}

func encode(t testing.TB, k wire.Kind, media string, o runtime.Object) []byte {
	t.Helper()
	b, err := runtime.Encode(scheme.Codecs.EncoderForVersion(codec(scheme.Codecs, media), k.Version), o)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func decode(t testing.TB, codecs serializer.CodecFactory, k wire.Kind, media string, b []byte) runtime.Object {
	t.Helper()
	o, err := runtime.Decode(codecs.WithoutConversion().DecoderToVersion(codec(codecs, media), k.Version), b)
	if err != nil {
		t.Fatal(err)
	}
	return o
}

func trimmed(t testing.TB, o any) string {
	t.Helper()
	o, err := Transform(o)
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.MarshalIndent(o, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("%T %s", o, b)
}

func sameWhenRead(t *testing.T, k wire.Kind, o runtime.Object) {
	t.Helper()
	for name, media := range encodings {
		b := encode(t, k, media, o)
		want := trimmed(t, decode(t, scheme.Codecs, k, media, b))
		got := decode(t, wireCodecs, k, media, b)
		if reflect.TypeOf(got) != reflect.TypeOf(k.New()) {
			t.Fatalf("%s was decoded into %T", k.Name, got)
		}
		if g := trimmed(t, got); g != want {
			t.Fatalf("%s, %s: %s", k.Name, name, firstDifference(g, want))
		}
	}
}

func firstDifference(got, want string) string {
	g, w := strings.Split(got, "\n"), strings.Split(want, "\n")
	for i := range min(len(g), len(w)) {
		if g[i] != w[i] {
			from := max(0, i-6)
			return fmt.Sprintf("line %d is %q, want %q, after:\n%s", i, g[i], w[i], strings.Join(w[from:i], "\n"))
		}
	}
	return fmt.Sprintf("%d lines, want %d", len(g), len(w))
}

func TestWireReadsWhatClientGoReads(t *testing.T) {
	for _, k := range wire.Kinds {
		t.Run(k.Name, func(t *testing.T) {
			b, err := os.ReadFile(filepath.Join(fixtures, strings.ToLower(k.Name)+"s.json"))
			if err != nil {
				t.Fatal(err)
			}
			var list struct{ Items []json.RawMessage }
			if err := json.Unmarshal(b, &list); err != nil || len(list.Items) == 0 {
				t.Fatalf("%d objects, %v", len(list.Items), err)
			}
			for _, raw := range list.Items {
				sameWhenRead(t, k, decode(t, scheme.Codecs, k, runtime.ContentTypeJSON, raw))
			}
			f := &filler{r: rand.New(rand.NewPCG(343, 1))} //nolint:gosec // test data
			for range 300 {
				o, err := scheme.Scheme.New(k.Version.WithKind(k.Name))
				if err != nil {
					t.Fatal(err)
				}
				f.fill(reflect.ValueOf(o).Elem(), 0)
				o.GetObjectKind().SetGroupVersionKind(k.Version.WithKind(k.Name))
				sameWhenRead(t, k, o)
			}
		})
	}
}

// filler sets every field of an object, or leaves some out, at random.
type filler struct{ r *rand.Rand }

func (f *filler) text() string { return fmt.Sprintf("t%d-é\"\\", f.r.IntN(1e6)) }

func (f *filler) fill(v reflect.Value, depth int) {
	switch p := v.Addr().Interface().(type) {
	case *metav1.Time:
		if f.r.IntN(4) > 0 {
			*p = metav1.NewTime(time.Unix(f.r.Int64N(2e9), 0).UTC())
		}
		return
	case *metav1.MicroTime:
		*p = metav1.NewMicroTime(time.Unix(f.r.Int64N(2e9), 1000*f.r.Int64N(1e6)).UTC())
		return
	case *resource.Quantity:
		*p = resource.MustParse([]string{"0", "100m", "1500m", "128Mi", "1.5Gi", "2", "1e3", "3T"}[f.r.IntN(8)])
		return
	case *intstr.IntOrString:
		*p = []intstr.IntOrString{intstr.FromInt32(f.r.Int32N(9000)), intstr.FromString("25%")}[f.r.IntN(2)]
		return
	case *metav1.FieldsV1:
		p.SetRawString(`{"f:a":{}}`)
		return
	case *map[string]string:
		*p = map[string]string{}
		for range f.r.IntN(3) {
			(*p)[f.text()] = f.text()
		}
		for a := range keepAnnotations {
			if f.r.IntN(2) == 0 {
				(*p)[a] = f.text()
			}
		}
		return
	}
	switch v.Kind() {
	case reflect.String:
		v.SetString(f.text())
	case reflect.Bool:
		v.SetBool(f.r.IntN(2) == 0)
	case reflect.Int32:
		v.SetInt(int64(int32(f.r.Uint32()))) //nolint:gosec // any number will do
	case reflect.Int64, reflect.Int:
		v.SetInt(f.r.Int64() - 1<<62)
	case reflect.Uint8:
		v.SetUint(uint64(f.r.IntN(256)))
	case reflect.Float64:
		v.SetFloat(f.r.Float64())
	case reflect.Pointer:
		if f.r.IntN(4) == 0 || depth > 14 {
			return
		}
		v.Set(reflect.New(v.Type().Elem()))
		f.fill(v.Elem(), depth+1)
	case reflect.Slice:
		if depth > 14 {
			return
		}
		n := f.r.IntN(3)
		v.Set(reflect.MakeSlice(v.Type(), n, n))
		for i := range n {
			f.fill(v.Index(i), depth+1)
		}
	case reflect.Map:
		v.Set(reflect.MakeMap(v.Type()))
		for range f.r.IntN(3) {
			key, value := reflect.New(v.Type().Key()).Elem(), reflect.New(v.Type().Elem()).Elem()
			f.fill(key, depth+1)
			f.fill(value, depth+1)
			v.SetMapIndex(key, value)
		}
	case reflect.Struct:
		for i := range v.NumField() {
			if v.Type().Field(i).IsExported() {
				f.fill(v.Field(i), depth+1)
			}
		}
	default:
		panic(v.Type().String())
	}
}

// BenchmarkReadPods is a list of 500 pods from the answer to the cache's objects, as the agent
// reads it now and as it did with client-go's types.
func BenchmarkReadPods(b *testing.B) {
	items := loadList[corev1.Pod](b, "pods.json")
	list := &corev1.PodList{}
	for i := range 500 {
		p := items[i%len(items)].DeepCopy()
		p.Name = fmt.Sprintf("%s-%d", p.Name, i)
		list.Items = append(list.Items, *p)
	}
	k := wire.Kinds[0]
	for name, media := range encodings {
		answer := encode(b, k, media, list)
		for from, codecs := range map[string]serializer.CodecFactory{"wire": wireCodecs, "client-go": scheme.Codecs} {
			b.Run(name+"/"+from, func(b *testing.B) {
				b.ReportAllocs()
				b.SetBytes(int64(len(answer)))
				for b.Loop() {
					objs, err := apimeta.ExtractList(decode(b, codecs, k, media, answer))
					if err != nil || len(objs) != 500 {
						b.Fatal(len(objs), err)
					}
					for _, o := range objs {
						_, _ = Transform(o)
					}
				}
			})
		}
	}
}
