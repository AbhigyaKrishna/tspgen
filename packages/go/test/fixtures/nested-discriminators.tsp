@service namespace N;
@discriminator("kind")
model Fish { kind: string; age: int32; }
@discriminator("sharktype")
model Shark extends Fish { kind: "shark"; sharktype: string; }
model Saw extends Shark { sharktype: "saw"; teeth: int32; }
model Goblin extends Shark { sharktype: "goblin"; }
model Salmon extends Fish { kind: "salmon"; river: string; }
@discriminated(#{ envelope: "none", discriminatorPropertyName: "type" })
union Pet { fish: Fish, cat: Cat }
model Cat { lives: int32 }
model Tank { fish: Fish[]; pet: Pet; }
@route("/tank") op get(): Tank;