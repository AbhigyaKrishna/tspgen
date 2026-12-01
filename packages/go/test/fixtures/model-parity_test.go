package models

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func decodeTuples(t *testing.T, data string, ignoreUnknown bool) (*Tuples, error) {
	t.Helper()
	var value *Tuples
	err := DecodeJSON([]byte(data), &value, ignoreUnknown, true, true)
	return value, err
}

func TestTupleWire(t *testing.T) {
	value, err := decodeTuples(t, `{"pair":["a",1],"nested":[{"count":2},null],"checked":["ab",true],"list":[["x",false],["y",true]]}`, false)
	if err != nil {
		t.Fatal(err)
	}
	if value.Pair.Item1 != "a" || value.Pair.Item2 != 1 || value.Nested.Item1.Count != 2 || value.Nested.Item2 != nil {
		t.Fatalf("decoded %+v %+v", value.Pair, value.Nested)
	}
	if value.Nested.Item1.Size == nil || *value.Nested.Item1.Size != 7 {
		t.Fatal("defaults apply inside tuple items")
	}
	if len(value.List) != 2 || value.List[1].Item1 != "y" || !value.List[1].Item2 || value.OptionalPair != nil {
		t.Fatalf("list %+v", value.List)
	}
	out, err := json.Marshal(value)
	want := `{"pair":["a",1],"nested":[{"count":2,"size":7},null],"checked":["ab",true],"list":[["x",false],["y",true]]}`
	if err != nil || string(out) != want {
		t.Fatalf("encoded %s %v", out, err)
	}
	// Positional nulls survive explicit-null policies; defaults inside items are dropped.
	out, err = EncodeJSON(value, false, false)
	want = `{"checked":["ab",true],"list":[["x",false],["y",true]],"nested":[{"count":2},null],"pair":["a",1]}`
	if err != nil || string(out) != want {
		t.Fatalf("policy encoded %s %v", out, err)
	}
	if out, _ := json.Marshal(&TuplesPair{Item1: "z", Item2: -3}); string(out) != `["z",-3]` {
		t.Fatalf("pair %s", out)
	}
}

func TestTupleRejects(t *testing.T) {
	valid := map[string]string{
		"pair": `["a",1]`, "nested": `[{"count":2},null]`, "checked": `["ab",true]`, "list": `[]`,
	}
	build := func(key, raw string) string {
		parts := []string{}
		for _, name := range []string{"pair", "nested", "checked", "list"} {
			item := valid[name]
			if name == key {
				item = raw
			}
			parts = append(parts, `"`+name+`":`+item)
		}
		return "{" + strings.Join(parts, ",") + "}"
	}
	for _, c := range []struct{ key, raw, why string }{
		{"pair", `["a"]`, "too few items"},
		{"pair", `["a",1,2]`, "too many items"},
		{"pair", `{"item1":"a","item2":1}`, "objects are not tuples"},
		{"pair", `["a","x"]`, "item types"},
		{"checked", `["a",true]`, "scalar constraints of items"},
		{"nested", `[{"count":0},1]`, "nested model validation"},
		{"nested", `[null,1]`, "non-nullable item"},
		{"nested", `[{"count":1,"bogus":1},1]`, "strict keys inside items"},
	} {
		if _, err := decodeTuples(t, build(c.key, c.raw), false); err == nil {
			t.Errorf("%s: %s accepted", c.why, c.raw)
		}
	}
	if _, err := decodeTuples(t, build("nested", `[{"count":1,"bogus":1},1]`), true); err != nil {
		t.Fatalf("ignore-unknown-keys inside items: %v", err)
	}
	if err := (&TuplesChecked{Item1: "a", Item2: true}).Validate(); err == nil {
		t.Fatal("Validate checks item constraints")
	}
}

func TestStringEncodedWire(t *testing.T) {
	input := `{"id":"9007199254740993","small":"-5","flag":"true","ratio":"1.5","amount":"12.50",` +
		`"big":"123456789012345678901234567890","nullable":null,"ids":["1","2"],"byName":{"a":"3"},"flags":["false"],` +
		`"bounded":"10","generic":{"value":"4"}}`
	var value *Encoded
	if err := DecodeJSON([]byte(input), &value, false, true, true); err != nil {
		t.Fatal(err)
	}
	if value.Id != 9007199254740993 || value.Small != -5 || !bool(value.Flag) || value.Ratio != 1.5 || value.Amount != "12.50" {
		t.Fatalf("decoded %+v", value)
	}
	if value.Big != "123456789012345678901234567890" || value.Nullable != nil || value.Ids[1] != 2 || value.ByName["a"] != 3 {
		t.Fatalf("decoded %+v", value)
	}
	if value.Flags[0] || value.Generic.Value != 4 || value.WithDefault == nil || *value.WithDefault != 7 || value.Maybe != nil {
		t.Fatalf("decoded %+v", value)
	}
	out, err := json.Marshal(value)
	want := `{"id":"9007199254740993","small":"-5","flag":"true","ratio":"1.5","amount":"12.50",` +
		`"big":"123456789012345678901234567890","nullable":null,"ids":["1","2"],"byName":{"a":"3"},"flags":["false"],` +
		`"bounded":"10","withDefault":"7","generic":{"value":"4"}}`
	if err != nil || string(out) != want {
		t.Fatalf("encoded %s %v", out, err)
	}
	if out, err := EncodeJSON(value, false, false); err != nil || strings.Contains(string(out), "withDefault") {
		t.Fatalf("defaults compare in wire form: %s %v", out, err)
	}
	for _, c := range []struct{ from, to string }{
		{`"id":"9007199254740993"`, `"id":9007199254740993`},
		{`"small":"-5"`, `"small":"abc"`},
		{`"small":"-5"`, `"small":" 5"`},
		{`"small":"-5"`, `"small":"\"5\""`},
		{`"small":"-5"`, `"small":"99999999999"`},
		{`"flag":"true"`, `"flag":"1"`},
		{`"flag":"true"`, `"flag":true`},
		{`"big":"123456789012345678901234567890"`, `"big":"1.5"`},
		{`"ids":["1","2"]`, `"ids":[1,2]`},
		{`"bounded":"10"`, `"bounded":"9"`},
		{`"generic":{"value":"4"}`, `"generic":{"value":4}`},
	} {
		if err := DecodeJSON([]byte(strings.Replace(input, c.from, c.to, 1)), &value, false, true, true); err == nil {
			t.Errorf("accepted %s", c.to)
		}
	}
	var number StringInt64
	if err := DecodeParameter("42", &number); err != nil || number != 42 {
		t.Fatalf("parameter %v %v", number, err)
	}
	if text, err := EncodeParameter(number); err != nil || text != "42" {
		t.Fatalf("parameter text %q %v", text, err)
	}
	if err := DecodeParameter("4x", &number); err == nil {
		t.Fatal("parameter text must be a number")
	}
	if err := ValidateValue(&Encoded{Big: "1.5"}); err == nil {
		t.Fatal("StringInteger validates integer text")
	}
}

func TestMixedEnumWire(t *testing.T) {
	var value *Enums
	if err := DecodeJSON([]byte(`{"mixed":"text","list":[1,1.5,"text",1.0],"maybe":1}`), &value, false, true, true); err != nil {
		t.Fatal(err)
	}
	if value.Mixed != MixedText || value.List[0] != MixedOne || value.List[1] != MixedHalf || value.List[3] != MixedOne || *value.Maybe != MixedOne {
		t.Fatalf("decoded %+v", value)
	}
	out, err := json.Marshal(value)
	if err != nil || string(out) != `{"mixed":"text","list":[1,1.5,"text",1],"maybe":1}` {
		t.Fatalf("encoded %s %v", out, err)
	}
	for _, raw := range []string{`"1"`, `2`, `"other"`, `true`, `"Text"`} {
		if err := DecodeJSON([]byte(`{"mixed":`+raw+`,"list":[]}`), &value, false, true, true); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	if _, err := json.Marshal(Mixed("nope")); err == nil {
		t.Fatal("unknown values cannot be encoded")
	}
	var lenient Lenient
	for _, raw := range []string{`3`, `"2"`, `"high"`} {
		if err := json.Unmarshal([]byte(raw), &lenient); err != nil || lenient != LenientUNKNOWN {
			t.Fatalf("enum-unknown %s: %q %v", raw, lenient, err)
		}
	}
	if err := lenient.Validate(); err != nil {
		t.Fatal(err)
	}
	var invalid *ValidationError
	if _, err := json.Marshal(lenient); !errors.As(err, &invalid) {
		t.Fatalf("UNKNOWN cannot be encoded: %v", err)
	}
	if err := json.Unmarshal([]byte(`2`), &lenient); err != nil || lenient != LenientTwo {
		t.Fatalf("numeric member %q %v", lenient, err)
	}
	if err := DecodeJSON([]byte(`{"mixed":1,"list":[],"choices":[["a",1],1.5,"text"]}`), &value, false, true, true); err != nil {
		t.Fatal(err)
	}
	choices := *value.Choices
	if choices[0].Tup == nil || choices[0].Tup.Item2 != 1 || *choices[1].Mix != MixedHalf || *choices[2].Mix != MixedText {
		t.Fatalf("union variants %+v", choices)
	}
	if out, err := json.Marshal(choices); err != nil || string(out) != `[["a",1],1.5,"text"]` {
		t.Fatalf("union encoded %s %v", out, err)
	}
	var mixed Mixed
	if err := DecodeParameter("1.5", &mixed); err != nil || mixed != MixedHalf {
		t.Fatalf("parameter %q %v", mixed, err)
	}
	if text, err := EncodeParameter(MixedOne); err != nil || text != "1" {
		t.Fatalf("parameter text %q %v", text, err)
	}
	if err := DecodeParameter("2", &mixed); err == nil {
		t.Fatal("unknown parameter text")
	}
}
