@service namespace S;

model User {
  @visibility(Lifecycle.Read) id: string;
  @visibility(Lifecycle.Create) password: string;
  @minLength(2) name: string;
  nickname?: string;
  nested?: User;
}

@route("/users") interface Users {
  @get read(@path id: string): User;
  @post create(@body body: User): User;
  @patch update(@path id: string, @body body: User): User;
}
