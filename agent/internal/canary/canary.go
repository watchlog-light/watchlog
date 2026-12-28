// SPDX-License-Identifier: AGPL-3.0-only

// Package canary helps the tests that plant a value and look for it in everything the agent
// holds (ADR-343). Only tests import it.
package canary

import (
	"fmt"
	"reflect"
	"strings"
)

// Value is what the tests set an environment variable to.
const Value = "canary-7f3a-value"

// In says where in v, followed through every pointer, field and element, text holds Value; ""
// when nowhere does. Fields that aren't exported are read too.
func In(v any) string {
	return in(reflect.ValueOf(v), fmt.Sprintf("%T", v), map[uintptr]bool{})
}

func in(v reflect.Value, path string, seen map[uintptr]bool) string {
	switch v.Kind() {
	case reflect.String:
		if strings.Contains(v.String(), Value) {
			return path
		}
	case reflect.Interface:
		if !v.IsNil() {
			return in(v.Elem(), path, seen)
		}
	case reflect.Pointer:
		if v.IsNil() || seen[v.Pointer()] {
			return ""
		}
		seen[v.Pointer()] = true
		return in(v.Elem(), path, seen)
	case reflect.Struct:
		for i := range v.NumField() {
			if p := in(v.Field(i), path+"."+v.Type().Field(i).Name, seen); p != "" {
				return p
			}
		}
	case reflect.Map:
		for it := v.MapRange(); it.Next(); {
			key := fmt.Sprintf("%s[%v]", path, it.Key())
			if p := in(it.Key(), path+"'s key", seen); p != "" {
				return p
			}
			if p := in(it.Value(), key, seen); p != "" {
				return p
			}
		}
	case reflect.Slice, reflect.Array:
		if v.Type().Elem().Kind() == reflect.Uint8 {
			b := make([]byte, v.Len())
			for i := range b {
				b[i] = byte(v.Index(i).Uint()) //nolint:gosec // a byte
			}
			if strings.Contains(string(b), Value) {
				return path
			}
			return ""
		}
		for i := range v.Len() {
			if p := in(v.Index(i), fmt.Sprintf("%s[%d]", path, i), seen); p != "" {
				return p
			}
		}
	}
	return ""
}
