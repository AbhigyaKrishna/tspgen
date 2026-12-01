package models

import (
	"encoding/json"
	"testing"
)

func decodePatch(t *testing.T, data string) *Patch {
	t.Helper()
	var value *Patch
	if err := DecodeJSON([]byte(data), &value, false, true, true); err != nil {
		t.Fatalf("%s: %v", data, err)
	}
	return value
}

func encoded(t *testing.T, value any) string {
	t.Helper()
	out, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func TestPresenceRoundTrip(t *testing.T) {
	absent := decodePatch(t, `{"required":null}`)
	if absent.Label.IsPresent() || !absent.Label.IsZero() || absent.Inner.IsPresent() || absent.Required != nil {
		t.Fatalf("absent %+v", absent)
	}
	if out := encoded(t, absent); out != `{"required":null}` {
		t.Fatalf("absent encoded %s", out)
	}
	null := decodePatch(t, `{"label":null,"inner":null,"items":null,"count":null,"required":"x"}`)
	if !null.Label.IsNull() || !null.Inner.IsNull() || !null.Items.IsNull() || !null.Count.IsNull() {
		t.Fatalf("null %+v", null)
	}
	if _, ok := null.Label.Get(); ok {
		t.Fatal("null has no value")
	}
	want := `{"label":null,"inner":null,"items":null,"count":null,"required":"x"}`
	if out := encoded(t, null); out != want {
		t.Fatalf("null encoded %s", out)
	}
	value := decodePatch(t, `{"label":"hi","inner":{"name":"ab"},"items":[1,2],"count":"9007199254740993","plain":"p","required":null}`)
	label, ok := value.Label.Get()
	inner, _ := value.Inner.Get()
	items, _ := value.Items.Get()
	count, _ := value.Count.Get()
	if !ok || label != "hi" || inner.Name != "ab" || len(items) != 2 || count != 9007199254740993 || *value.Plain != "p" {
		t.Fatalf("value %+v", value)
	}
	want = `{"label":"hi","inner":{"name":"ab"},"items":[1,2],"count":"9007199254740993","plain":"p","required":null}`
	if out := encoded(t, value); out != want {
		t.Fatalf("value encoded %s", out)
	}
}

func TestPresencePolicies(t *testing.T) {
	null := decodePatch(t, `{"label":null,"required":null}`)
	// Explicit nulls of Optional fields survive explicitNulls=false; absent fields stay absent with encodeDefaults.
	if out, err := EncodeJSON(null, false, false); err != nil || string(out) != `{"label":null}` {
		t.Fatalf("explicitNulls=false: %s %v", out, err)
	}
	if out, err := EncodeJSON(null, true, true); err != nil || string(out) != `{"label":null,"plain":null,"required":null}` {
		t.Fatalf("encodeDefaults=true: %s %v", out, err)
	}
}

func TestPresenceValidation(t *testing.T) {
	for _, data := range []string{
		`{"code":"a","required":null}`,
		`{"inner":{"name":"a"},"required":null}`,
		`{"inner":{"name":"ab","bogus":1},"required":null}`,
		`{"inner":{},"required":null}`,
		`{"items":[null],"required":null}`,
		`{"count":9,"required":null}`,
	} {
		var value *Patch
		if err := DecodeJSON([]byte(data), &value, false, true, true); err == nil {
			t.Errorf("accepted %s", data)
		}
	}
	decodePatch(t, `{"code":null,"required":null}`)
	decodePatch(t, `{"code":"ab","required":null}`)
	if err := (&Patch{Code: OptionalOf("a")}).Validate(); err == nil {
		t.Fatal("Validate checks present values")
	}
	if err := ValidateValue(&Patch{Inner: OptionalOf(&Inner{Name: "a"})}); err == nil {
		t.Fatal("ValidateValue walks present values")
	}
	if err := (&Patch{Code: OptionalNull[string]()}).Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestPresenceSetters(t *testing.T) {
	var patch Patch
	patch.Label.Set("x")
	patch.Code.SetNull()
	patch.Inner = OptionalOf(&Inner{Name: "ab"})
	if out := encoded(t, &patch); out != `{"label":"x","code":null,"inner":{"name":"ab"},"required":null}` {
		t.Fatalf("encoded %s", out)
	}
	patch.Label.Clear()
	if out := encoded(t, &patch); out != `{"code":null,"inner":{"name":"ab"},"required":null}` {
		t.Fatalf("cleared %s", out)
	}
}

func TestPresenceGeneric(t *testing.T) {
	for data, state := range map[string]string{`{}`: "absent", `{"value":null}`: "null", `{"value":3}`: "value"} {
		var wrapped *Wrapper[int32]
		if err := DecodeJSON([]byte(data), &wrapped, false, true, true); err != nil {
			t.Fatal(err)
		}
		got := "absent"
		if wrapped.Value.IsNull() {
			got = "null"
		} else if v, ok := wrapped.Value.Get(); ok && v == 3 {
			got = "value"
		}
		if got != state || encoded(t, wrapped) != data {
			t.Fatalf("%s: %s %s", data, got, encoded(t, wrapped))
		}
	}
}
