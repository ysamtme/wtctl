import assert from "node:assert/strict";
import { test } from "node:test";
import { XmlDocument, sameData } from "../src/documents.js";
import { catalogQuery } from "../src/query.js";
import { verifyFields, verifyRemovals } from "../src/verification.js";
import { fakeRuntime } from "./fake-server.js";

test("правка сохраняет неизвестный упорядоченный XML, атрибуты, комментарии, CDATA и экранированные значения", () => {
  const source =
    '<sample legacy="yes"><id>0x123</id><!--keep--><extra flag="x"><child><![CDATA[a<b]]></child></extra><name>A</name><tail> </tail></sample>';
  const changed = XmlDocument.parse(source).patch({ name: 'B & "C"' });
  assert.equal(changed.after.data.name, 'B & "C"');
  assert.equal(changed.after.data.tail, " ");
  assert.match(changed.after.xml, /<!--keep-->/);
  assert.match(changed.after.xml, /<!\[CDATA\[a<b\]\]>/);
  assert.match(changed.after.xml, /legacy="yes"/);
  assert.match(changed.after.xml, /<extra flag="x">/);
  assert.ok(changed.after.xml.indexOf("<extra") < changed.after.xml.indexOf("<name>"));
});
test("ID нельзя менять через путь с индексом; неудавшаяся правка из нескольких изменений локально атомарна", () => {
  const document = XmlDocument.parse("<sample><id>1</id><name>A</name></sample>");
  const original = document.snapshot();
  assert.throws(() => document.patch({ "id[0]": "2" }), /ID объекта изменить нельзя/);
  assert.throws(
    () =>
      document.patch([
        { op: "set", path: "name", value: "B" },
        { op: "set", path: "missing.child", value: "C" },
      ]),
    /нет родительского поля/,
  );
  assert.deepEqual(document.snapshot(), original);
});
test("сырые поля Data документа сохраняются; извлечение из ответа SOAP использует только прямой Data", () => {
  const raw = "<sample><id>1</id><Data><field>value</field></Data></sample>";
  assert.deepEqual(JSON.parse(JSON.stringify(XmlDocument.parse(raw).snapshot().data.Data)), {
    field: "value",
  });
  const soap = `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope/"><s:Body><LoadDocResponse><Data>${raw}</Data></LoadDocResponse></s:Body></s:Envelope>`;
  assert.equal(XmlDocument.parse(soap).snapshot().type, "sample");
});
test("пробелы в скаляре влияют на fingerprint, а отступы документа — нет", () => {
  assert.notEqual(
    XmlDocument.parse("<sample><text> </text></sample>").snapshot().fingerprint,
    XmlDocument.parse("<sample><text></text></sample>").snapshot().fingerprint,
  );
  assert.equal(
    XmlDocument.parse("<sample><text>x</text></sample>").snapshot().fingerprint,
    XmlDocument.parse("<sample>\n  <text>x</text>\n</sample>").snapshot().fingerprint,
  );
});
test("ссылка, под которой сервер положил копию объекта, читается как ID", () => {
  const source =
    "<position><id>1</id><basic_collaborator_id>0x65D0777BD9FBF8AD\n\t\t<sd><fullname>Лебедев Андрей</fullname></sd>\n\t</basic_collaborator_id><org_id>\n<sd><name>x</name></sd></org_id><doc_info>\n<creation><user_login>u</user_login></creation></doc_info></position>";
  const document = XmlDocument.parse(source);
  const data = document.snapshot().data;
  assert.equal(data.basic_collaborator_id, "0x65D0777BD9FBF8AD");
  assert.equal(data.org_id, "");
  assert.deepEqual(JSON.parse(JSON.stringify(data.doc_info)), { creation: { user_login: "u" } });
  // То же значение, записанное снова, совпадает с прочитанным; структура там, где просили
  // значение, — это расхождение, а не сбой самого сравнения.
  const fields = [{ path: "basic_collaborator_id", type: "integer" }];
  verifyFields({ basic_collaborator_id: "0x65D0777BD9FBF8AD" }, data, fields);
  assert.throws(
    () => verifyFields({ doc_info: "text" }, data, [{ path: "doc_info", type: "integer" }]),
    /не приняли запрошенные значения/,
  );
  const changed = document.patch({ basic_collaborator_id: "0x2" });
  assert.equal(changed.after.data.basic_collaborator_id, "0x2");
  assert.doesNotMatch(changed.after.xml, /Лебедев/);
});
test("повторяющиеся элементы списка требуют индекса и сохраняют соседние элементы", () => {
  const document = XmlDocument.parse(
    "<sample><id>1</id><params><param><value>A</value></param><param><value>B</value></param></params></sample>",
  );
  assert.throws(() => document.patch({ "params.param.value": "C" }), /Таких полей несколько/);
  const result = document.patch([
    { op: "set", path: "params.param[1].value", value: "C" },
    { op: "remove", path: "params.param[0]" },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.after.data.params)), { param: { value: "C" } });
});

test("чтение после записи допускает отсутствие пустых контейнеров на любой глубине без потери текста и атрибутов", () => {
  const original =
    "<sample><id>1</id><group><items>\n<item><name>x</name></item>\n</items></group></sample>";
  const actual = XmlDocument.parse("<sample><id>1</id></sample>").snapshot();
  for (const path of ["group.items.item[name=x]", "group.items.item[0]"]) {
    const changed = XmlDocument.parse(original).patch([{ op: "remove", path }]);
    verifyFields(changed.after.data, actual.data, [], undefined, original);
    verifyRemovals(changed.after.data, actual.data, changed.changes);
    assert.notEqual(changed.after.fingerprint, actual.fingerprint);
  }
  for (const source of [
    "<sample><id>1</id><group><value/></group></sample>",
    "<sample><id>1</id><group><nested><value/></nested></group></sample>",
  ])
    verifyFields(XmlDocument.parse(source).snapshot().data, actual.data, [], undefined, source);
  for (const source of [
    '<sample><id>1</id><group flag="x"><value/></group></sample>',
    "<sample><id>1</id><group>text<value/></group></sample>",
    "<sample><id>1</id><group> </group></sample>",
    "<sample><id>1</id><group><value>text</value></group></sample>",
  ]) {
    assert.throws(
      () =>
        verifyFields(XmlDocument.parse(source).snapshot().data, actual.data, [], undefined, source),
      { code: "READ_BACK_MISMATCH" },
    );
  }
  verifyFields({ field: "" }, {}, []);
});

test("правка по ключу обновляет тот же элемент и сохраняет неизвестный XML", () => {
  const source =
    '<sample><custom_elems><!--keep--><custom_elem flag="x"><name>tub_num</name><value>A</value><unknown><![CDATA[a<b]]></unknown></custom_elem><custom_elem><name>other</name><value>B</value></custom_elem></custom_elems></sample>';
  const document = XmlDocument.parse(source);
  const path = "custom_elems.custom_elem[name=tub_num].value";
  const first = document.patch({ [path]: "1" });
  assert.deepEqual(first.changes, [{ op: "set", path, before: "A", after: "1" }]);
  const second = document.patch({ [path]: "2" }).after;
  assert.equal(second.xml, source.replace("<value>A</value>", "<value>2</value>"));
  const removed = document.patch([{ op: "remove", path }]);
  verifyRemovals(removed.after.data, removed.after.data, removed.changes);
  assert.throws(() => verifyRemovals(removed.after.data, removed.before.data, removed.changes), {
    code: "READ_BACK_MISMATCH",
  });
});

test("set по ключу добавляет недостающий элемент и создаёт его отсутствующий контейнер", () => {
  for (const source of [
    "<sample><custom_elems><custom_elem><name>other</name><value>B</value></custom_elem></custom_elems></sample>",
    "<sample><title>A</title></sample>",
  ]) {
    const document = XmlDocument.parse(source);
    const after = document.patch({ "custom_elems.custom_elem[name=tub_num].value": "1" }).after;
    assert.match(after.xml, /<custom_elem><name>tub_num<\/name><value>1<\/value><\/custom_elem>/);
    if (source.includes("other"))
      assert.ok(after.xml.indexOf("other") < after.xml.indexOf("tub_num"));
    else assert.equal(after.data.title, "A");
    assert.throws(
      () => document.patch({ "custom_elems.custom_elem[name=tub_num].missing.child": "X" }),
      (error: any) =>
        error.code === "PATCH_PATH_MISSING" &&
        error.hint.includes('{"custom_elems.custom_elem[name=tub_num].missing": {…}}'),
    );
    // Элемент, созданный по ключу, принимает этот ключ: другое значение поля-ключа — ошибка.
    assert.throws(() => document.patch({ "custom_elems.custom_elem[name=new].name": true }), {
      code: "INVALID_PATCH",
    });
    assert.equal(
      document.patch({ "custom_elems.custom_elem[name=new].name": "new" }).after.xml.match(/new/g)
        ?.length,
      1,
    );
    assert.match(
      document.patch({ "custom_elems.custom_elem[name=new].name": "renamed" }).after.xml,
      /<custom_elem><name>renamed<\/name><\/custom_elem>/,
    );
    const nested = document.patch({ "custom_elems.custom_elem[name=deep].group.value": "2" });
    assert.match(nested.after.xml, /<name>deep<\/name><group><value>2<\/value><\/group>/);
  }
});

test("remove по пути, которому ничего не соответствует, отклоняет всю правку", () => {
  const source =
    "<sample><title>A</title><custom_elems><custom_elem><name>tub_num</name><value>1</value></custom_elem><custom_elem><name>other</name></custom_elem></custom_elems></sample>";
  const document = XmlDocument.parse(source);
  const original = document.snapshot();
  for (const path of [
    "custom_elems.custom_elem[name=missing]",
    "custom_elems.custom_elem[name=missing].value",
    "custom_elems.custom_elem[5]",
    "absent.child",
    "absent",
  ]) {
    assert.throws(
      () =>
        document.patch([
          { op: "remove", path: "custom_elems.custom_elem[name=tub_num]" },
          { op: "remove", path },
        ]),
      (error: any) =>
        error.code === "PATCH_PATH_MISSING" &&
        error.message === `remove: в документе нет ${path}.` &&
        error.details.path === path,
    );
    assert.deepEqual(document.snapshot(), original);
  }
  // Удалённый элемент списка показан ключом и полями, а не одними именами полей.
  const removed = document.patch([
    { op: "remove", path: "custom_elems.custom_elem[name=tub_num]" },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(removed.changes)), [
    {
      op: "remove",
      path: "custom_elems.custom_elem[name=tub_num]",
      before: { name: "tub_num", value: "1" },
    },
  ]);
  assert.throws(() => verifyRemovals(removed.after.data, removed.before.data, removed.changes), {
    code: "READ_BACK_MISMATCH",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(removed.after.data.custom_elems)), {
    custom_elem: { name: "other" },
  });
});

test("значение, равное записанному, в changes не попадает", () => {
  const document = XmlDocument.parse(
    "<sample><title>A</title><when>2026-01-02T09:30:00+00:00</when><flag>true</flag><off>0</off><ref>0x1F</ref><items><item><name>x</name></item></items></sample>",
  );
  const same = document.patch({
    title: "A",
    when: "2026-01-02T09:30:00",
    flag: true,
    off: false,
    ref: "31",
    "items.item[name=x]": { name: "x" },
  });
  assert.deepEqual(same.changes, []);
  assert.equal(same.after.fingerprint, same.before.fingerprint);
  assert.deepEqual(document.patch({ title: "A", flag: false }).changes, [
    { op: "set", path: "flag", before: "true", after: false },
  ]);
});

test("повторяющиеся ключи и несовпадающие ключи замены отклоняют всю правку", () => {
  const duplicate = XmlDocument.parse(
    "<sample><title>A</title><items><item><name>x</name></item><item><name>x</name></item></items></sample>",
  );
  const before = duplicate.snapshot();
  for (const op of ["set", "remove"]) {
    assert.throws(
      () =>
        duplicate.patch([
          { op: "set", path: "title", value: "changed" },
          { op, path: "items.item[name=x]", value: { name: "x" } },
        ]),
      { code: "AMBIGUOUS_PATCH" },
    );
    assert.deepEqual(duplicate.snapshot(), before);
  }
  // Ключ, записанный иначе, — тот же ID: элемент находится, а не дублируется.
  const members = XmlDocument.parse(
    "<group><members><member><person_id>0x1F</person_id><note>a</note></member></members></group>",
  );
  assert.match(
    members.patch({ "members.member[person_id=31].note": "b" }).after.xml,
    /^<group><members><member><person_id>0x1F<\/person_id><note>b<\/note><\/member><\/members><\/group>$/,
  );
  assert.equal(
    members.patch([{ op: "remove", path: "members.member[person_id=0x1f]" }]).changes.length,
    1,
  );
  // Удаление всех элементов списка — это удаление списка; запись об изменении называет то, что содержит структура.
  assert.throws(
    () => duplicate.patch([{ op: "remove", path: "items.item" }]),
    (error: any) =>
      error.code === "AMBIGUOUS_PATCH" &&
      error.hint === 'Чтобы убрать все элементы, нужно удалить сам список: remove ["items"].',
  );
  assert.deepEqual(
    XmlDocument.parse("<sample><title>A</title></sample>").patch({
      items: { item: [{ name: "a" }, { name: "b" }], note: "n" },
    }).changes,
    [{ op: "set", path: "items", after: { item: "[2 items]", note: "n" } }],
  );
  const document = XmlDocument.parse("<sample><items><item><name>x</name></item></items></sample>");
  const original = document.snapshot();
  for (const value of [{ name: "y" }, { value: "missing key" }, "scalar", [{ name: "x" }]]) {
    assert.throws(() => document.patch({ "items.item[name=x]": value }));
    assert.deepEqual(document.snapshot(), original);
  }
});

test("целые элементы по ключу можно добавлять и заменять с точными лексическими ключами", () => {
  const document = XmlDocument.parse("<sample><items></items></sample>");
  for (const key of ["01", "1", " a.b=c[😀&\"' ", ""]) {
    const path = `items.item[name=${key}]`;
    document.patch({ [path]: { name: key, value: "before" } });
    document.patch({ [path]: { name: key, value: "after" } });
  }
  assert.deepEqual(JSON.parse(JSON.stringify(document.snapshot().data.items)), {
    item: ["01", "1", " a.b=c[😀&\"' ", ""].map((name) => ({ name, value: "after" })),
  });
  assert.throws(() => document.patch({ "items.item[name=bad]key]": { name: "bad]key" } }), {
    code: "INVALID_PATCH_PATH",
  });
  assert.throws(() => document.patch({ "id[name=x]": { name: "x" } }), { code: "IMMUTABLE_ID" });
  assert.throws(
    () =>
      verifyRemovals(
        { item: { name: "01" } },
        { item: { name: "1", value: "retained" } },
        [{ op: "remove", path: "item[name=01].value" }],
        [{ path: "item.name", type: "integer" }],
      ),
    { code: "READ_BACK_MISMATCH" },
  );
});
test("недопустимые символы XML и непарные суррогаты отказывают до применения любой правки", () => {
  const document = XmlDocument.parse("<sample><name>before</name></sample>");
  const before = document.snapshot();
  for (const value of ["\u0000", "\u000B", "\uD800", "\uDC00", "\uFFFE"]) {
    assert.throws(
      () => XmlDocument.parse(`<sample><name>${value}</name></sample>`),
      /недопустимый символ/,
    );
    assert.throws(() => XmlDocument.create("sample", { name: value }), /недопустимый символ/);
    assert.throws(
      () =>
        document.patch([
          { op: "set", path: "name", value: "changed" },
          { op: "set", path: "other", value },
        ]),
      /недопустимый символ/,
    );
    assert.deepEqual(document.snapshot(), before);
  }
  assert.equal(XmlDocument.create("sample", { name: "😀\t\n\r" }).snapshot().data.name, "😀\t\n\r");
});
test("создание добавляет экранированный атрибут SPXML-FORM и сохраняет согласованный тип платформы", () => {
  const formUrl = 'x-local://wtv/wtv_sample.xmd?test="quoted"&value=1';
  const snapshot = XmlDocument.create("sample", { id: "1", name: "Example" }, formUrl).snapshot();
  assert.equal(snapshot.type, "sample");
  assert.equal(snapshot.formUrl, formUrl);
  assert.match(snapshot.xml, /SPXML-FORM=/);
  assert.match(snapshot.xml, /&quot;/);
  assert.match(snapshot.xml, /&amp;/);
  assert.equal(XmlDocument.parse(snapshot.xml).snapshot().formUrl, formUrl);
  assert.throws(() => XmlDocument.create("prefix:sample", {}, formUrl), /имя типа объекта/);
  assert.throws(() => XmlDocument.create("sample", {}, "\u0000"), /недопустимый символ/);
});
test("DSL запроса экранирует кавычки и отклоняет инъекцию выражений, небезопасные числа и неизвестные операторы", () => {
  assert.equal(
    catalogQuery("collaborators", { fullname: "O'Connor" }),
    "for $elem in collaborators where ($elem/fullname = 'O''Connor') return $elem",
  );
  assert.throws(
    () => catalogQuery("collaborators return $elem;", {}),
    /catalog: «collaborators return .elem;» не подходит — нужно имя/,
  );
  assert.throws(() => catalogQuery("collaborators", { id: Number.MAX_SAFE_INTEGER + 1 }), {
    code: "INVALID_FILTER_VALUE",
  });
  assert.throws(
    () => catalogQuery("collaborators", { id: { sql: "delete" } }),
    /Операторы условия/,
  );
  assert.throws(() => catalogQuery("collaborators", { id: {} }), /нет оператора/);
});

test("фильтры каталога записывают малые дробные числа десятичными литералами XQuery", () => {
  for (const value of [1e-7, -2.5e-7, 1.23456789e-7, Number.MIN_VALUE, 0.000001, 1.5, -0]) {
    const query = catalogQuery("resources", { value });
    const token = /^for \$elem in resources where \(\$elem\/value = (.+)\) return \$elem$/.exec(
      query,
    )?.[1];
    assert.ok(token);
    assert.match(token, /^-?\d+(?:\.\d+)?$/);
    assert.equal(Number(token), value === 0 ? 0 : value);
  }
  assert.equal(
    catalogQuery("resources", { value: { gte: -2.5e-7, in: [1e-7, "1e-7"] } }),
    "for $elem in resources where ($elem/value >= -0.00000025) and (($elem/value = 0.0000001 or $elem/value = '1e-7')) return $elem",
  );
  for (const value of [NaN, Infinity, -Infinity, 1e21])
    assert.throws(() => catalogQuery("resources", { value }), {
      code: "INVALID_FILTER_VALUE",
    });
});

test("XML документа использует общее точное однократное раскрытие числовых ссылок и сохраняет буквальный CDATA", () => {
  const source =
    '<sample a="&#9;&#x1F600;"><text>&#13;&#10;&amp;#10;&#38;#xA;&#x26;#10;</text><literal><![CDATA[&#10;&nbsp;]]></literal></sample>';
  const snapshot = XmlDocument.parse(source).snapshot();
  assert.equal(snapshot.data.text, "\r\n&#10;&#xA;&#10;");
  assert.equal(snapshot.data.literal, "&#10;&nbsp;");
  const patched = XmlDocument.parse(source).patch({ newField: "safe" }).after;
  assert.equal(patched.data.text, snapshot.data.text);
  assert.equal(patched.data.literal, snapshot.data.literal);
  const roundTrip = XmlDocument.parse(patched.xml).snapshot();
  assert.equal(roundTrip.data.text, snapshot.data.text);
  assert.equal(roundTrip.data.literal, snapshot.data.literal);
  assert.match(patched.xml, /a="&#9;/);
  assert.match(patched.xml, /&#13;/);
  assert.equal(roundTrip.fingerprint, patched.fingerprint);
  const attrDocument = XmlDocument.parse(
    '<sample SPXML-FORM="x-local://wtv/a&#13;b.xmd"><text><![CDATA[&#13;]]></text></sample>',
  ).patch({ field: "changed" }).after;
  assert.equal(XmlDocument.parse(attrDocument.xml).snapshot().formUrl, "x-local://wtv/a\rb.xmd");
  assert.equal(XmlDocument.parse(attrDocument.xml).snapshot().data.text, "&#13;");
  const html = XmlDocument.parse(
    "<sample><html><![CDATA[<!DOCTYPE html><p>&nbsp;</p>]]></html><!-- <!DOCTYPE literal> --></sample>",
  ).patch({ name: "changed" }).after;
  assert.equal(XmlDocument.parse(html.xml).snapshot().data.html, "<!DOCTYPE html><p>&nbsp;</p>");
  assert.throws(
    () => XmlDocument.parse("<sample><text>&nbsp;</text></sample>"),
    /нет среди допустимых/,
  );
  assert.throws(() => XmlDocument.parse('<sample a="&#xD800;"/>'), /недопустимый символ/);
});

test("общая правка сохраняет нетронутые ссылки на внешние объекты и отклоняет перезапись по устаревшим метаданным", () => {
  const document = XmlDocument.parse(
    '<sample><group><title>old</title><html EXT-OBJECT-ID="123" SIZE="50000"/></group></sample>',
  );
  const changed = document.patch({ "group.title": "new" });
  assert.match(changed.after.xml, /EXT-OBJECT-ID="123" SIZE="50000"/);
  const before = document.snapshot();
  for (const patch of [
    { "group.html": "new bytes" },
    { group: { title: "replacement" } },
    [{ op: "remove", path: "group.html" }],
  ]) {
    assert.throws(() => document.patch(patch), /большое поле/);
    assert.deepEqual(document.snapshot(), before);
  }
});

test("проверочное чтение, noop и serverChanged допускают нормализацию переводов строк XML (CRLF и CR в LF), но ловят отличия текста", async () => {
  const fields = [
    { path: "html", type: "string" },
    { path: "code_text", type: "string" },
  ];
  verifyFields(
    { html: "строка 1\r\nстрока 2\r\n", code_text: "a\rb\r\nc" },
    { html: "строка 1\nстрока 2\n", code_text: "a\nb\nc" },
    fields,
  );
  assert.throws(
    () => verifyFields({ html: "строка 1\r\nстрока 2" }, { html: "строка 1\nстрока 2 " }, fields),
    { code: "READ_BACK_MISMATCH" },
  );
  // Для integer-полей нормализация переводов строк не применяется.
  assert.throws(
    () => verifyFields({ count: "1\r" }, { count: "1\n" }, [{ path: "count", type: "integer" }]),
    { code: "READ_BACK_MISMATCH" },
  );
  // В verifyRemovals ключи элементов списка сравниваются строго, без склейки CRLF и LF.
  assert.throws(
    () =>
      verifyRemovals(
        { items: { item: [{ name: "a\nb", val: "2" }] } },
        { items: { item: [{ name: "a\r\nb", val: "1" }, { name: "a\nb" }] } },
        [{ op: "remove", path: "items.item[name=a\r\nb].val" }],
        [{ path: "items.item.name", type: "string" }],
      ),
    { code: "READ_BACK_MISMATCH" },
  );
  assert.equal(sameData({ a: "1\r\n2", b: ["x\ry"] }, { a: "1\n2", b: ["x\ny"] }), false);
  assert.equal(sameData({ a: "1\r\n2", b: ["x\ry"] }, { a: "1\n2", b: ["x\ny"] }, {}), true);
  assert.equal(sameData({ a: "1\r\n2" }, { a: "1\n3" }, {}), false);

  // Повторная правка с CRLF поверх уже сохранённого LF — noop; для integer (в том числе вложенного в структуру) — не noop.
  const makeNoopDoc = () =>
    XmlDocument.parse(
      "<tpl><id>1</id><html>a\nb</html><count>1\n</count><group><count>9\n</count><text>x\ny</text></group></tpl>",
    );
  const fieldTypes = new Map([
    ["html", "string"],
    ["count", "integer"],
    ["group.count", "integer"],
    ["group.text", "string"],
  ]);
  assert.equal(makeNoopDoc().patch({ html: "a\r\nb" }, fieldTypes).changes.length, 0);
  assert.equal(
    makeNoopDoc().patch({ group: { count: "9\n", text: "x\r\ny" } }, fieldTypes).changes.length,
    0,
  );
  assert.equal(makeNoopDoc().patch({ count: "1\r" }, fieldTypes).changes.length, 1);
  assert.equal(makeNoopDoc().patch({ "group.count": "9\r" }, fieldTypes).changes.length, 1);
  assert.equal(
    makeNoopDoc().patch({ group: { count: "9\r", text: "x\ny" } }, fieldTypes).changes.length,
    1,
  );

  // verifyRemovals ловит оставшееся поле и при нормализации ключа сервером (a\r\nb -> a\nb).
  assert.throws(
    () =>
      verifyRemovals(
        { items: { item: [{ name: "a\r\nb" }] } },
        { items: { item: [{ name: "a\nb", val: "kept" }] } },
        [{ op: "remove", path: "items.item[name=a\r\nb].val" }],
      ),
    { code: "READ_BACK_MISMATCH" },
  );
  // А если сервер нормализовал ключ и действительно удалил поле — проверка проходит.
  verifyRemovals(
    { items: { item: [{ name: "a\r\nb" }] } },
    { items: { item: [{ name: "a\nb" }] } },
    [{ op: "remove", path: "items.item[name=a\r\nb].val" }],
  );

  // Полный цикл objects.create и objects.patch, когда сервер нормализует CRLF -> LF (в обычном поле и в CDATA).
  let storedXml = "";
  const { runtime } = fakeRuntime(
    {
      "native.spxml2.getAppInfo": {
        default_db_name: "wt_data",
        databases: [{ id: "wt_data", catalogs: [{ id: "tpls", object_type: "tpl" }] }],
      },
      "native.spxml2.getForm":
        '<SPXML-FORM><tpl><id TYPE="integer"/><html TYPE="string"/><code_text TYPE="string" STORE-SECTION="cdata"/><other TYPE="string"/></tpl></SPXML-FORM>',
      "native.lds.getNewObjectId": { ObjectID: "123456" },
      "native.lds.putDoc": (args) => {
        // Сервер разбирает XML, нормализует переводы строк значений к LF и пишет code_text в CDATA.
        const parsed = XmlDocument.parse(String(args.data)).snapshot().data;
        const norm = (value: unknown) => String(value ?? "").replace(/\r\n?/g, "\n");
        const esc = (s: string) =>
          s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        storedXml = `<tpl><id>${esc(norm(parsed.id))}</id><html>${esc(norm(parsed.html))}</html><code_text><![CDATA[${norm(parsed.code_text)}]]></code_text><other>${esc(norm(parsed.other))}</other></tpl>`;
        return { PutDocResult: "true" };
      },
      "native.lds.loadDoc": () => ({
        kind: "binary",
        bytes: new TextEncoder().encode(storedXml),
        contentType: "text/xml",
      }),
    },
    { permissions: { write: true, execute: false } },
  );
  try {
    const created = await runtime.call("objects.create", {
      type: "tpl",
      data: {
        html: "<p>один</p>\r\n<p>два</p>",
        code_text: "var x = 1;\r\nvar y = 2;\r",
        other: "alpha\r\nbeta",
      },
    });
    assert.equal(created.ok, true, JSON.stringify(created));
    const id = (created.data as { id: string }).id;

    // Неизменённое поле other приходит с CRLF до правки и с LF после сохранения — не должно попасть в serverChanged.
    storedXml = storedXml.replace("<other>alpha\nbeta</other>", "<other>alpha&#13;\nbeta</other>");
    const patched = await runtime.call("objects.patch", {
      id,
      patch: { html: "<p>один</p>\r\n<p>три</p>", code_text: "var z = 3;\r\n" },
    });
    assert.equal(patched.ok, true, JSON.stringify(patched));
    assert.equal((patched.data as { serverChanged?: string[] }).serverChanged, undefined);

    // Повторная правка того же текста в CRLF — noop без записи.
    const repeat = await runtime.call("objects.patch", {
      id,
      patch: { html: "<p>один</p>\r\n<p>три</p>" },
    });
    assert.equal(repeat.ok, true, JSON.stringify(repeat));
    assert.equal((repeat.data as { noop: boolean }).noop, true);
  } finally {
    await runtime.close();
  }
});

test("сверка bool:false с учётом DEFAULT, подсказка INVALID_PATCH_PATH и парный diff структур/списков", async () => {
  for (const fields of [
    [{ path: "flag", type: "bool" }],
    [{ path: "flag", type: "bool", default: "false" }],
  ]) {
    for (const v of [false, "false", "0", 0]) {
      verifyFields({ flag: v }, {}, fields);
      verifyFields({ flag: v }, { flag: "" }, fields);
    }
    assert.throws(() => verifyFields({ flag: true }, {}, fields), { code: "READ_BACK_MISMATCH" });
    assert.throws(() => verifyFields({ flag: false }, { flag: "1" }, fields), {
      code: "READ_BACK_MISMATCH",
    });
  }
  for (const fields of [
    [{ path: "flag", type: "bool", default: "true" }],
    [{ path: "flag", type: "bool", default: "1" }],
  ]) {
    assert.throws(() => verifyFields({ flag: false }, {}, fields), { code: "READ_BACK_MISMATCH" });
    verifyFields({ flag: false }, { flag: "0" }, fields);
  }

  let storedXml = "";
  let omitDefaultTrue = false;
  const { runtime } = fakeRuntime(
    {
      "native.spxml2.getAppInfo": {
        default_db_name: "wt_data",
        databases: [{ id: "wt_data", catalogs: [{ id: "flags", object_type: "flag_doc" }] }],
      },
      "native.spxml2.getForm":
        '<SPXML-FORM><flag_doc><id TYPE="integer"/><active TYPE="bool" DEFAULT="false"/><plain TYPE="bool"/><enabled TYPE="bool" DEFAULT="true"/></flag_doc></SPXML-FORM>',
      "native.lds.getNewObjectId": { ObjectID: "100" },
      "native.lds.putDoc": (args) => {
        const p = XmlDocument.parse(String(args.data)).snapshot().data;
        const body = [
          `<id>${String(p.id)}</id>`,
          ...(p.active === "true" || p.active === "1" ? ["<active>1</active>"] : []),
          ...(p.plain === "true" || p.plain === "1" ? ["<plain>1</plain>"] : []),
          ...(!omitDefaultTrue && p.enabled !== undefined
            ? [`<enabled>${String(p.enabled)}</enabled>`]
            : []),
        ].join("");
        storedXml = `<flag_doc>${body}</flag_doc>`;
        return { PutDocResult: "true" };
      },
      "native.lds.loadDoc": () => ({
        kind: "binary",
        bytes: new TextEncoder().encode(storedXml),
        contentType: "text/xml",
      }),
    },
    { permissions: { write: true, execute: false } },
  );
  try {
    const created = await runtime.call("objects.create", {
      type: "flag_doc",
      data: { active: false, plain: false, enabled: true },
    });
    assert.equal(created.ok, true);
    const id = (created.data as { id: string }).id;
    assert.equal((await runtime.call("objects.patch", { id, patch: { active: true } })).ok, true);
    assert.equal((await runtime.call("objects.patch", { id, patch: { active: false } })).ok, true);
    omitDefaultTrue = true;
    assert.equal(
      (await runtime.call("objects.patch", { id, patch: { enabled: false } })).error?.code,
      "READ_BACK_MISMATCH",
    );
  } finally {
    await runtime.close();
  }

  // INVALID_PATCH_PATH даёт примеры синтаксиса пути.
  assert.throws(
    () =>
      XmlDocument.parse("<sample><id>1</id></sample>").patch({
        'list.item["code"="abc"].name': "x",
      }),
    (e: any) =>
      e.code === "INVALID_PATCH_PATH" &&
      e.hint?.includes("elem[0].field") &&
      e.hint?.includes("list.item[code=abc].name"),
  );

  // Парная сводка diff показывает изменённые вложенные поля и элементы списка.
  assert.deepEqual(
    XmlDocument.parse("<sample><items><item><a>1</a><b>2</b></item></items></sample>").patch({
      items: { item: [{ a: "1", b: "3" }] },
    }).changes,
    [{ op: "set", path: "items", before: { item: { b: "2" } }, after: { item: { b: "3" } } }],
  );
  assert.deepEqual(
    XmlDocument.parse(
      "<sample><items><item><name>A</name><v>1</v></item><item><name>B</name><v>2</v></item></items></sample>",
    ).patch({
      items: {
        item: [
          { name: "A", v: "1" },
          { name: "B", v: "3" },
        ],
      },
    }).changes,
    [
      {
        op: "set",
        path: "items",
        before: { item: { "[1]": { v: "2" } } },
        after: { item: { "[1]": { v: "3" } } },
      },
    ],
  );
  assert.deepEqual(
    XmlDocument.parse("<sample><items><item><name>A</name></item></items></sample>").patch({
      items: { item: [{ name: "A" }, { name: "B" }] },
    }).changes,
    [
      {
        op: "set",
        path: "items",
        before: { item: { length: 1 } },
        after: { item: { length: 2, "[1]": { name: "B" } } },
      },
    ],
  );
  const protoDiff = XmlDocument.parse("<sample><box><__proto__>1</__proto__></box></sample>").patch(
    { box: Object.fromEntries([["__proto__", "2"]]) },
  ).changes;
  assert.deepEqual(protoDiff[0]?.after, Object.fromEntries([["__proto__", "2"]]));
});
