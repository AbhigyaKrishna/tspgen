package models_test

import (
  "strings"
  "testing"

  "example.com/nested/models"
)

func TestNested(t *testing.T) {
  input := `{"fish":[{"kind":"shark","sharktype":"saw","age":3,"teeth":40},{"kind":"salmon","age":1,"river":"Yukon"},{"kind":"shark","sharktype":"goblin","age":9}],"pet":{"type":"fish","kind":"shark","sharktype":"saw","age":2,"teeth":7}}`
  var tank models.Tank
  if err := models.DecodeJSON([]byte(input), &tank, false, true, true, "_"); err != nil {
    t.Fatal(err)
  }
  saw := tank.Fish[0].Shark
  if saw == nil || saw.Saw == nil || saw.Saw.Teeth != 40 || saw.Saw.Age != 3 {
    t.Fatalf("saw: %+v", tank.Fish[0])
  }
  if tank.Fish[1].Salmon == nil || tank.Fish[1].Salmon.River != "Yukon" || tank.Fish[2].Shark.Goblin == nil {
    t.Fatalf("others: %+v", tank.Fish)
  }
  if tank.Pet.Fish == nil || tank.Pet.Fish.Shark == nil || tank.Pet.Fish.Shark.Saw.Teeth != 7 {
    t.Fatalf("pet: %+v", tank.Pet)
  }
  out, err := models.EncodeJSON(&tank, false, true)
  if err != nil {
    t.Fatal(err)
  }
  for _, want := range []string{`"kind":"shark"`, `"sharktype":"saw"`, `"sharktype":"goblin"`, `"kind":"salmon"`} {
    if !strings.Contains(string(out), want) {
      t.Errorf("missing %s in %s", want, out)
    }
  }
  var again models.Tank
  if err := models.DecodeJSON(out, &again, false, true, true, "_"); err != nil || again.Fish[0].Shark.Saw.Teeth != 40 || again.Pet.Fish.Shark.Saw.Teeth != 7 {
    t.Fatalf("round trip: %v %s", err, out)
  }
  for _, bad := range []string{
    `{"fish":[{"kind":"shark","sharktype":"hammer","age":1}],"pet":{"type":"cat","lives":9}}`,
    `{"fish":[{"kind":"whale","age":1}],"pet":{"type":"cat","lives":9}}`,
  } {
    if err := models.DecodeJSON([]byte(bad), &again, false, true, true, "_"); err == nil {
      t.Errorf("accepted %s", bad)
    }
  }
}
