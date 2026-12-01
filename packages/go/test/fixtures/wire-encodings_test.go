package models_test

import (
  "strings"
  "testing"
  "time"

  "example.com/wire/models"
)

func TestWireEncodings(t *testing.T) {
  at := time.Date(2026, 12, 1, 8, 30, 0, 0, time.UTC)
  event := models.Event{
    HttpDate: models.HTTPDate{Time: at},
    Unix: models.UnixTime{Time: at},
    Iso: models.ISODuration(90*time.Minute + 1500*time.Millisecond),
    Seconds: models.DurationSeconds(1500 * time.Millisecond),
    Millis: models.DurationMilliseconds(2 * time.Second),
    Token: models.Base64URL{0xfb, 0xff, 0x01},
    Tags: models.PipeDelimited[string]{"a", "b c"},
    Counts: &models.CommaDelimited[int32]{1, 2},
  }
  payload, err := models.EncodeJSON(&event, false, true)
  if err != nil {
    t.Fatal(err)
  }
  text := string(payload)
  for _, want := range []string{
    `"httpDate":"Tue, 01 Dec 2026 08:30:00 GMT"`, `"unix":1796113800`, `"iso":"PT1H30M1.5S"`, `"seconds":1.5`,
    `"millis":2000`, `"token":"-_8B"`, `"tags":"a|b c"`, `"counts":"1,2"`,
  } {
    if !strings.Contains(text, want) {
      t.Errorf("missing %s in %s", want, text)
    }
  }
  var decoded models.Event
  if err := models.DecodeJSON(payload, &decoded, false, true, true, "_"); err != nil {
    t.Fatal(err)
  }
  if !decoded.HttpDate.Equal(at) || !decoded.Unix.Equal(at) || decoded.Iso != event.Iso || decoded.Seconds != event.Seconds ||
    decoded.Millis != event.Millis || string(decoded.Token) != string(event.Token) || len(decoded.Tags) != 2 || decoded.Tags[1] != "b c" || (*decoded.Counts)[1] != 2 {
    t.Fatalf("round trip: %+v", decoded)
  }
  var iso models.ISODuration
  for input, want := range map[string]time.Duration{"P1DT2H": 26 * time.Hour, "PT0.5S": 500 * time.Millisecond, "-PT1M": -time.Minute, "P1W": 7 * 24 * time.Hour} {
    if err := iso.UnmarshalText([]byte(input)); err != nil || time.Duration(iso) != want {
      t.Errorf("%s: %v %v", input, time.Duration(iso), err)
    }
  }
  for _, bad := range []string{"P1Y", "PT", "1H", "P"} {
    if err := iso.UnmarshalText([]byte(bad)); err == nil {
      t.Errorf("accepted %s", bad)
    }
  }
  if err := models.DecodeJSON([]byte(strings.Replace(text, "Tue, 01 Dec 2026", "2026-12-01", 1)), &decoded, false, true, true, "_"); err == nil {
    t.Error("an RFC 3339 date must not decode as an RFC 7231 date")
  }
}
