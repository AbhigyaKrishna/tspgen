package models

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestLifecycleProjections(t *testing.T) {
	if _, ok := reflect.TypeOf(User{}).FieldByName("Password"); ok {
		t.Fatal("read payloads omit create-only properties")
	}
	if _, ok := reflect.TypeOf(UserCreate{}).FieldByName("Id"); ok {
		t.Fatal("create payloads omit read-only properties")
	}
	if field, _ := reflect.TypeOf(UserCreate{}).FieldByName("Nested"); field.Type != reflect.TypeOf(&UserCreate{}) {
		t.Fatalf("recursive references keep the projection: %v", field.Type)
	}
	var created *UserCreate
	if err := DecodeJSON([]byte(`{"password":"p","name":"ab","nested":{"password":"q","name":"cd"}}`), &created, false, true, true); err != nil {
		t.Fatal(err)
	}
	if err := DecodeJSON([]byte(`{"id":"1","password":"p","name":"ab"}`), &created, false, true, true); err == nil {
		t.Fatal("strict decoding rejects read-only properties in create payloads")
	}
	if err := DecodeJSON([]byte(`{"password":"p","name":"a"}`), &created, false, true, true); err == nil {
		t.Fatal("projections keep property constraints")
	}
	var updated *UserUpdate
	if err := DecodeJSON([]byte(`{"name":"ab"}`), &updated, false, true, true); err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(&User{Id: "1", Name: "ab"})
	if string(out) != `{"id":"1","name":"ab"}` {
		t.Fatalf("read payload %s", out)
	}
}
