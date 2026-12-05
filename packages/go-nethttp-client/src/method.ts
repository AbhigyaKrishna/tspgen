import type { GoHTTPOperation, GoWireOptions } from "@abhigyakrishna/tspgen-go";

type Param = GoHTTPOperation["params"][number];
type Success = GoHTTPOperation["successes"][number];

export interface ClientMethodContext {
  client: string;
  wire: GoWireOptions;
  maxResponseSize: number;
  usesGenericMethods: boolean;
  /** Generated version and where it travels, when the operation's service sends one. */
  apiVersion?: { in: "header" | "query"; name: string; constant: string };
  /** Auth options as scheme ids; undefined for operations without auth. */
  auth?: string[][];
  headAsBoolean: boolean;
  pageLinks: boolean;
  /** features.request-helpers: statements filling headers before a request is validated and built. */
  prepare: string[];
  mergePatch: boolean;
}

const q = (value: string) => JSON.stringify(value);

function encodeValues(param: Param, value: string): string[] {
  return [
    `values, err := encodeParameter(${value}, ${param.codec === "json"}, ${param.explode && param.location === "query"}, ${q(param.delimiter)})`,
    "if err != nil {",
    "return nil, err",
    "}",
  ];
}

function guarded(param: Param, body: string[]): string[] {
  const value = `request.${param.field}`;
  return [param.optional ? `if ${value} != nil {` : "{", ...body, "}"];
}

/** Statements setting `expanded` to a list's or record's RFC 6570 expansion, operator prefix included. */
function expandLines(param: Param, prefix: string, operator: string, reserved: boolean): string[] {
  const separator = !param.explode
    ? ","
    : operator === ";"
      ? param.expansion === "list"
        ? `;${param.wireName}=`
        : ";"
      : operator || ",";
  const start = param.explode && operator === ";" && param.expansion === "record" ? q(";") : prefix;
  return [
    `expanded, err := expandPath(request.${param.field}, ${start}, ${q(separator)}, ${param.explode}, ${reserved})`,
    "if err != nil {",
    `return nil, fmt.Errorf("invalid path parameter %s: %w", ${q(param.wireName)}, err)`,
    "}",
  ];
}

function pathLines(op: GoHTTPOperation): string[] {
  const lines: string[] = [];
  if (op.pathSteps) {
    lines.push('path := ""');
    const declaredGroups = new Set<number>();
    for (const step of op.pathSteps) {
      if ("literal" in step) {
        lines.push(`path += ${q(step.literal)}`);
        continue;
      }
      if (step.group !== undefined && !declaredGroups.has(step.group)) {
        declaredGroups.add(step.group);
        lines.push(`pathGroup${step.group} := false`);
      }
      const param = op.params[step.param];
      const prefixLines =
        step.group !== undefined
          ? [
              `sep := ${q(step.prefix)}`,
              `if pathGroup${step.group} {`,
              `sep = ${q(step.continuedPrefix ?? ",")}`,
              "}",
              `pathGroup${step.group} = true`,
            ]
          : [];
      const prefixExpr = step.group !== undefined ? "sep" : q(step.prefix);
      if (param.expansion) {
        lines.push(
          ...guarded({ ...param, optional: step.optional }, [
            ...prefixLines,
            ...expandLines(param, prefixExpr, step.operator ?? "", step.reserved),
            "path += expanded",
          ]),
        );
        continue;
      }
      const escape = step.reserved
        ? [
            ...prefixLines,
            'segments := strings.Split(values[0], "/")',
            "for i := range segments {",
            "segments[i] = url.PathEscape(segments[i])",
            "}",
            `path += ${prefixExpr} + strings.Join(segments, "/")`,
          ]
        : [
            `if values[0] == "." || values[0] == ".." {`,
            `return nil, fmt.Errorf("invalid path parameter %s: %q", ${q(param.wireName)}, values[0])`,
            "}",
            ...prefixLines,
            `path += ${prefixExpr} + url.PathEscape(values[0])`,
          ];
      lines.push(
        ...guarded({ ...param, optional: step.optional }, [
          ...encodeValues({ ...param, explode: false }, `request.${param.field}`),
          ...escape,
        ]),
      );
    }
    return lines;
  }
  lines.push(`path := ${q(op.path)}`);
  for (const param of op.params.filter((item) => item.location === "path")) {
    if (param.expansion) {
      lines.push(
        "{",
        ...expandLines(param, q(""), "", false),
        `path = strings.ReplaceAll(path, ${q(`{${param.wireName}}`)}, expanded)`,
        "}",
      );
      continue;
    }
    lines.push(
      "{",
      ...encodeValues({ ...param, explode: false }, `request.${param.field}`),
      `if values[0] == "." || values[0] == ".." {`,
      `return nil, fmt.Errorf("invalid path parameter %s: %q", ${q(param.wireName)}, values[0])`,
      "}",
      `path = strings.ReplaceAll(path, ${q(`{${param.wireName}}`)}, url.PathEscape(values[0]))`,
      "}",
    );
  }
  return lines;
}

function placement(param: Param): string {
  switch (param.location) {
    case "query":
      return `query.Add(${q(param.wireName)}, value)`;
    case "header":
      return `req.Header.Add(${q(param.wireName)}, value)`;
    case "cookie":
    case "path":
      return `req.AddCookie(&http.Cookie{Name: ${q(param.wireName)}, Value: value})`;
  }
}

function parameterLines(op: GoHTTPOperation, location: Param["location"]): string[] {
  return op.params
    .filter((param) => param.location === location)
    .flatMap((param) =>
      guarded(param, [
        ...encodeValues(param, `request.${param.field}`),
        "for _, value := range values {",
        placement(param),
        "}",
      ]),
    );
}

function bodyLines(op: GoHTTPOperation, ctx: ClientMethodContext): string[] {
  const body = op.body;
  if (!body) return [];
  const ct = q(body.contentType);
  const nulls = ctx.mergePatch
    ? ["if payload, err = mergePatchNulls(payload, request.NullProperties); err != nil {", "return nil, err", "}"]
    : [];
  const open =
    ctx.mergePatch && body.optional
      ? ["if request.Body != nil || len(request.NullProperties) > 0 {"]
      : body.optional || ["file", "multipart", "jsonl", "raw-bytes", "raw-text"].includes(body.kind)
        ? ["if request.Body != nil {"]
        : ["{"];
  switch (body.kind) {
    case "json":
      return [
        ...open,
        `payload, err := models.EncodeJSON(request.Body, ${ctx.wire.encodeDefaults}, ${ctx.wire.explicitNulls})`,
        "if err != nil {",
        "return nil, err",
        "}",
        ...nulls,
        "body = bytes.NewReader(payload)",
        `contentType = ${ct}`,
        "}",
      ];
    case "xml":
      return [
        ...open,
        `payload, err := models.EncodeXML(request.Body, ${q(body.xmlRoot!)})`,
        "if err != nil {",
        "return nil, err",
        "}",
        "body = bytes.NewReader(payload)",
        `contentType = ${ct}`,
        "}",
      ];
    case "text":
      return [
        ...open,
        "raw, err := models.EncodeParameter(request.Body)",
        "if err != nil {",
        "return nil, err",
        "}",
        "body = strings.NewReader(raw)",
        `contentType = ${ct}`,
        "}",
      ];
    case "bytes":
      return [
        body.optional ? "if request.Body != nil {" : "{",
        "body = bytes.NewReader(request.Body)",
        `contentType = ${ct}`,
        "}",
      ];
    case "file":
      return [
        ...open,
        "body = bytes.NewReader(request.Body.Contents)",
        `contentType = fileContentType(request.Body, ${ct})`,
        "filename = request.Body.Filename",
        ...(body.optional ? [] : ["} else {", 'return nil, errors.New("missing file body")']),
        "}",
      ];
    case "multipart": {
      const mixed = body.contentType.startsWith("multipart/") && !body.contentType.startsWith("multipart/form-data");
      return [
        ...open,
        "var buffer bytes.Buffer",
        "writer := multipart.NewWriter(&buffer)",
        "if err := request.Body.writeParts(writer); err != nil {",
        "return nil, err",
        "}",
        "if err := writer.Close(); err != nil {",
        "return nil, err",
        "}",
        "body = bytes.NewReader(buffer.Bytes())",
        mixed
          ? `contentType = ${q(body.contentType.split(";")[0])} + "; boundary=" + writer.Boundary()`
          : "contentType = writer.FormDataContentType()",
        ...(body.optional ? [] : ["} else {", 'return nil, errors.New("missing multipart body")']),
        "}",
      ];
    }
    case "jsonl":
      return [
        ...open,
        "reader, writer := io.Pipe()",
        "pipeReader = reader",
        "items := request.Body",
        "go func() {",
        "var failure error",
        `items(func(item ${body.item!.type}) bool {`,
        `payload, err := models.EncodeJSON(item, ${ctx.wire.encodeDefaults}, ${ctx.wire.explicitNulls})`,
        "if err == nil {",
        "_, err = writer.Write(append(payload, '\\n'))",
        "}",
        "failure = err",
        "return err == nil",
        "})",
        "writer.CloseWithError(failure)",
        "}()",
        "body = reader",
        `contentType = ${ct}`,
        "}",
      ];
    case "raw-bytes":
    case "raw-text":
    case "sse":
      return [...open, "body = request.Body", `contentType = ${ct}`, "}"];
  }
}

/** The request builder: path, query, body and headers; credentials are applied when sending. */
export function requestBuilder(op: GoHTTPOperation, ctx: ClientMethodContext): string[] {
  const version = ctx.apiVersion;
  const jsonl = op.body?.kind === "jsonl";
  const lines = [
    `func (c *${ctx.client}) new${op.name}Request(ctx context.Context, request ${op.request.name}) (${jsonl ? "_ *http.Request, retErr error" : "*http.Request, error"}) {`,
    ...(jsonl
      ? [
          "var pipeReader *io.PipeReader",
          "defer func() {",
          "if retErr != nil && pipeReader != nil {",
          "_ = pipeReader.Close()",
          "}",
          "}()",
        ]
      : []),
    ...pathLines(op),
    'u, err := url.Parse(strings.TrimRight(c.BaseURL, "/") + path)',
    "if err != nil {",
    "return nil, err",
    "}",
    "query := u.Query()",
    ...parameterLines(op, "query"),
    ...(version?.in === "query"
      ? [
          `if version := c.apiVersion(${version.constant}); version != "" {`,
          `query.Set(${q(version.name)}, version)`,
          "}",
        ]
      : []),
    "u.RawQuery = query.Encode()",
    "var body io.Reader",
    ...(op.body ? ['contentType := ""'] : []),
    ...(op.body?.kind === "file" ? ['filename := ""'] : []),
    ...bodyLines(op, ctx),
    `req, err := http.NewRequestWithContext(ctx, ${q(op.verb)}, u.String(), body)`,
    "if err != nil {",
    "return nil, err",
    "}",
    ...(op.body ? ['if contentType != "" {', 'req.Header.Set("Content-Type", contentType)', "}"] : []),
    ...(op.body?.kind === "file"
      ? [
          'if filename != "" {',
          'req.Header.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))',
          "}",
        ]
      : []),
    ...parameterLines(op, "header"),
    ...(op.accept.length
      ? ['if req.Header.Get("Accept") == "" {', `req.Header.Set("Accept", ${q(op.accept.join(", "))})`, "}"]
      : []),
    ...parameterLines(op, "cookie"),
    ...(version?.in === "header"
      ? [
          `if version := c.apiVersion(${version.constant}); version != "" {`,
          `req.Header.Set(${q(version.name)}, version)`,
          "}",
        ]
      : []),
    "return req, nil",
    "}",
  ];
  return lines;
}

export function authLiteral(ctx: ClientMethodContext): string {
  if (!ctx.auth) return "nil";
  return `[][]string{${ctx.auth.map((option) => `{${option.map(q).join(", ")}}`).join(", ")}}`;
}

function decodeInto(body: NonNullable<Success["body"]>, target: string, ctx: ClientMethodContext): string[] {
  const w = ctx.wire;
  switch (body.kind) {
    case "json":
      return [
        `err = models.DecodeJSON(payload, &${target}, ${w.ignoreUnknown}, ${w.validate}, ${w.defaults}, ${q(body.shape)})`,
      ];
    case "xml":
      return [
        `err = models.DecodeXML(payload, &${target}, ${w.ignoreUnknown}, ${w.validate}, ${w.defaults}, ${q(body.xmlRoot!)})`,
      ];
    case "text":
      return [`err = models.DecodeParameter(string(payload), &${target})`];
    case "bytes":
      return [`${target} = payload`];
    case "file":
      return [`${target} = responseFile(resp.Header, payload)`];
    case "multipart":
      return [
        'parts, partsErr := readFormParts(resp.Header.Get("Content-Type"), bytes.NewReader(payload))',
        "if partsErr != nil {",
        "err = partsErr",
        "return",
        "}",
        `${target}, err = read${body.form!.name}(parts)`,
      ];
    case "jsonl":
    case "raw-bytes":
    case "raw-text":
    case "sse":
      return [];
  }
}

function streamInto(
  op: GoHTTPOperation,
  body: NonNullable<Success["body"]>,
  target: string,
  success: Success,
  ctx: ClientMethodContext,
): string[] {
  const w = ctx.wire;
  switch (body.kind) {
    case "jsonl":
      return [
        `${target} = newJSONLinesStream(resp.Body, func(line []byte, item *${body.item!.type}) error {`,
        `return models.DecodeJSON(line, item, ${w.ignoreUnknown}, ${w.validate}, ${w.defaults}, ${q(body.item!.shape)})`,
        "})",
      ];
    case "sse": {
      const decode = body.event
        ? `decode${body.event.name}`
        : "func(message SSEMessage) (SSEMessage, bool, error) { return message, false, nil }";
      const reopen = op.simple
        ? [
            "var reopen func(string) (*http.Response, error)",
            "if c.reconnects(req.Method) {",
            "reopen = func(lastEventID string) (*http.Response, error) {",
            `retry, err := c.new${op.name}Request(ctx, request)`,
            "if err != nil {",
            "return nil, err",
            "}",
            'if lastEventID != "" {',
            'retry.Header.Set("Last-Event-ID", lastEventID)',
            "}",
            `return c.send(retry, ${authLiteral(ctx)})`,
            "}",
            "}",
          ]
        : ["var reopen func(string) (*http.Response, error)"];
      return [
        ...reopen,
        `${target} = newSSEStream(ctx, c, resp, func(status int) bool { return ${success.condition} }, reopen, ${decode})`,
      ];
    }
    case "bytes":
    case "file":
    case "json":
    case "multipart":
    case "raw-bytes":
    case "raw-text":
    case "text":
    case "xml":
      return [`${target} = resp.Body`];
  }
}

function headerLines(success: Success, ctx: ClientMethodContext, closeBody = false): string[] {
  const close = closeBody ? ["resp.Body.Close()"] : [];
  return success.headers.flatMap((header) => {
    const decode =
      header.codec === "json"
        ? `models.DecodeJSON([]byte(values[0]), &result.${header.field}, ${ctx.wire.ignoreUnknown}, ${ctx.wire.validate}, ${ctx.wire.defaults}, ${q(header.shape)})`
        : header.codec === "list"
          ? `models.DecodeParameterValues(${header.delimiter === "," ? "models.SplitHeaderValues(values)" : "values"}, &result.${header.field}, ${header.delimiter === ","}, ${q(header.delimiter)})`
          : `models.DecodeParameter(values[0], &result.${header.field})`;
    return [
      `if values := resp.Header.Values(${q(header.wireName)}); len(values) > 0 {`,
      `if err = ${decode}; err != nil {`,
      `err = fmt.Errorf("decode header %s: %w", ${q(header.wireName)}, err)`,
      ...close,
      "return",
      "}",
      ...(header.optional
        ? []
        : ["} else {", `err = fmt.Errorf("missing response header %s", ${q(header.wireName)})`, ...close, "return"]),
      "}",
    ];
  });
}

export function successBranch(
  op: GoHTTPOperation,
  success: Success,
  ctx: ClientMethodContext,
  stream: boolean,
): string[] {
  const lines: string[] = [];
  let target = "result";
  if (!op.simple) {
    lines.push(`result = &${op.response!.name}{StatusCode: status}`, ...headerLines(success, ctx, stream));
    target = success.body ? `result.${success.body.field}` : "";
  }
  if (success.body)
    lines.push(
      ...(stream ? streamInto(op, success.body, target, success, ctx) : decodeInto(success.body, target, ctx)),
    );
  return lines;
}

export function errorMapping(op: ClientOperation, ctx: ClientMethodContext): string[] {
  if (!op.errors.length) return [];
  const lines = ["if err != nil {", "var rawError *HTTPError", "if errors.As(err, &rawError) {"];
  const sorted = [...op.errors];
  for (const error of sorted) {
    lines.push(`if ${error.condition} {`, `typed := &${error.name}{StatusCode: rawError.StatusCode, Cause: rawError}`);
    if (error.bodyType) {
      const decode = error.xmlRoot
        ? `DecodeXML(rawError.Body, &typed.Body, ${ctx.wire.ignoreUnknown}, ${ctx.wire.validate}, ${ctx.wire.defaults}, ${q(error.xmlRoot)})`
        : `DecodeJSON(rawError.Body, &typed.Body, ${ctx.wire.ignoreUnknown}, ${ctx.wire.validate}, ${ctx.wire.defaults}, ${q(error.shape ?? "_")})`;
      lines.push(
        `if decodeErr := models.${decode}; decodeErr != nil {`,
        'err = fmt.Errorf("decode error response: %w", decodeErr)',
        "return",
        "}",
      );
    }
    lines.push("err = typed", "return", "}");
  }
  lines.push("}", "}");
  return lines;
}

export type ClientOperation = GoHTTPOperation & {
  errors: (GoHTTPOperation["errors"][number] & { condition: string })[];
};

function validationLines(op: GoHTTPOperation, ctx: ClientMethodContext): string[] {
  if (!ctx.wire.validate) return [];
  const lines: string[] = [];
  for (const param of op.params) lines.push(`if err = ${param.check}; err != nil {`, "return", "}");
  if (op.body?.check) {
    lines.push(`if err = ${op.body.check}; err != nil {`, "return", "}");
    if (op.body.kind === "json" || op.body.kind === "xml")
      lines.push("if err = models.ValidateValue(request.Body); err != nil {", "return", "}");
  }
  return lines;
}

/** A WebSocket handshake: the request's parameters and credentials, then the upgraded connection. */
function webSocketMethod(op: ClientOperation, ctx: ClientMethodContext): string[] {
  return [
    ...op.docs.map((line) => `// ${line}`),
    ...(op.docs.length ? ["//"] : []),
    `// ${op.name} opens a WebSocket connection; the caller owns it and must close it.`,
    `func (c *${ctx.client}) ${op.name}(ctx context.Context, request ${op.request.name}) (conn *websocket.Conn, err error) {`,
    ...ctx.prepare,
    ...validationLines(op, ctx),
    `req, err := c.new${op.name}Request(ctx, request)`,
    "if err != nil {",
    "return",
    "}",
    ...(ctx.auth ? [`if err = c.authorize(req, ${authLiteral(ctx)}); err != nil {`, "return", "}"] : []),
    "conn, err = c.dialWebSocket(ctx, req)",
    ...errorMapping(op, ctx),
    "return",
    "}",
  ];
}

/** Whether a HEAD operation returns a bool (features.head-as-boolean). */
export function booleanHead(op: GoHTTPOperation, ctx: ClientMethodContext): boolean {
  return (
    ctx.headAsBoolean && op.verb === "HEAD" && op.successes.every((success) => !success.body && !success.headers.length)
  );
}

function booleanHeadMethod(op: ClientOperation, ctx: ClientMethodContext): string[] {
  return [
    ...op.docs.map((line) => `// ${line}`),
    ...(op.docs.length ? ["//"] : []),
    `// ${op.name} reports whether the resource exists: true for a 2xx status, false for 404.`,
    `func (c *${ctx.client}) ${op.name}(ctx context.Context, request ${op.request.name}) (exists bool, err error) {`,
    ...ctx.prepare,
    ...validationLines(op, ctx),
    `req, err := c.new${op.name}Request(ctx, request)`,
    "if err != nil {",
    "return",
    "}",
    `resp, err := c.send(req, ${authLiteral(ctx)})`,
    "if err != nil {",
    "return",
    "}",
    `payload, err := readResponse(resp, ${ctx.maxResponseSize})`,
    "if err != nil {",
    "return",
    "}",
    "switch {",
    "case resp.StatusCode >= 200 && resp.StatusCode <= 299:",
    "exists = true",
    "case resp.StatusCode == http.StatusNotFound:",
    "default:",
    "err = &HTTPError{StatusCode: resp.StatusCode, Body: payload, Header: resp.Header}",
    "}",
    "return",
    "}",
  ];
}

/** The typed endpoint method. */
export function clientMethod(op: ClientOperation, ctx: ClientMethodContext): string[] {
  if (op.webSocket) return webSocketMethod(op, ctx);
  if (booleanHead(op, ctx)) return booleanHeadMethod(op, ctx);
  const results = op.responseType ? `result ${op.responseType}, err error` : "err error";
  const lines = [
    ...op.docs.map((line) => `// ${line}`),
    `func (c *${ctx.client}) ${op.name}(ctx context.Context, request ${op.request.name}) (${results}) {`,
    ...ctx.prepare,
    ...validationLines(op, ctx),
    `req, err := c.new${op.name}Request(ctx, request)`,
    "if err != nil {",
    "return",
    "}",
  ];
  const genericSimple =
    ctx.usesGenericMethods && op.simple && !ctx.auth && (!op.successes[0].body || op.successes[0].body.kind === "json");
  if (genericSimple) {
    const body = op.successes[0].body;
    lines.push(
      body
        ? `result, err = c.Do[${op.responseType}](req, ${op.status}, true, ${q(op.responseShape)})`
        : `_, err = c.Do[struct{}](req, ${op.status}, false)`,
    );
    lines.push(...errorMapping(op, ctx), "return", "}");
    return lines;
  }
  lines.push(
    `resp, err := c.send(req, ${authLiteral(ctx)})`,
    "if err != nil {",
    "return",
    "}",
    "status := resp.StatusCode",
  );
  const streamed = op.successes.find(
    (success) => success.body && ["sse", "jsonl", "raw-bytes", "raw-text"].includes(success.body.kind),
  );
  if (streamed) {
    lines.push(
      `if !(${streamed.condition}) {`,
      `payload, readErr := readResponse(resp, ${ctx.maxResponseSize})`,
      "if readErr != nil {",
      "err = readErr",
      "return",
      "}",
      "err = &HTTPError{StatusCode: status, Body: payload, Header: resp.Header}",
      "} else {",
      ...successBranch(op, streamed, ctx, true),
      "}",
    );
  } else {
    lines.push(
      `payload, err := readResponse(resp, ${ctx.maxResponseSize})`,
      "if err != nil {",
      "return",
      "}",
      "switch {",
    );
    for (const success of op.successes) {
      const media =
        success.shared && !success.shared.last
          ? ` && mediaMatches(resp.Header.Get("Content-Type"), []string{${success.shared.contentTypes.map(q).join(", ")}})`
          : "";
      lines.push(`case ${success.condition}${media}:`, ...successBranch(op, success, ctx, false));
    }
    lines.push("default:", "err = &HTTPError{StatusCode: status, Body: payload, Header: resp.Header}", "}");
  }
  lines.push(...errorMapping(op, ctx), "return", "}");
  return lines;
}
