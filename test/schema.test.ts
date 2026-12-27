import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SchemaReader, type SchemaResult, type SchemaTypesResult } from "../src/schema.js";
import { WsHcmApiError } from "../src/protocol/error.js";
import { buildXml, type XmlObject } from "../src/protocol/xml.js";
import { fakeRuntime, refusal, type Script } from "./fake-server.js";

const personUrl = "x-local://wtv/wtv_person.xmd";
const catalogUrl = "x-local://wtv/wtv_people.xmd";
const commonUrl = "x-local://wtv/wtv_common.xml";
const customUrl = "x-local://sample/lists/wtv_custom_templates.xml";
const languageUrl = "x-local://lngs/russian/const.xml";
const kindId = "9223372036854775807";
const wrap = (source: string) => `<SPXML-FORM>${source}</SPXML-FORM>`;
const forms = new Map([
  [
    personUrl,
    wrap(`<USE FORM="//wtv/base/person.xmd"/><person>
      <INHERIT TYPE="person_base"/>
      <manager_id TYPE="integer" FOREIGN-ARRAY="people" NOT-NULL="1" TITLE="Менеджер"/>
      <doc_info TYPE="doc_info_base" TITLE="Информация"><comment TYPE="string"/></doc_info>
      <codes MULTIPLE="1" PRIMARY-KEY="code"><code TYPE="string"/></codes>
      <status PROPERTY="1" TYPE="string" TITLE="##'Статус'##"/>
      <untranslated TYPE="string" TITLE="const=c_missing"/>
      <assign PROPERTY="1" PARAM="course_id" PARAM="date" PARAM="date"/>
      <get_groups PROPERTY="1"/><cached TEMP="1" TYPE="string"/><OnCreate/><DocDesc/>
    </person>`),
  ],
  [
    "x-local://wtv/base/person.xmd",
    wrap(`<USE FORM="name.xmd"/><person_base SAMPLE="1">
      <INHERIT TYPE="person_name_base"/><email TYPE="string" TITLE="Электронная почта"/>
      <fullname PROPERTY="1" EXPR="lastname &amp;&amp; firstname && middlename"/>
      <get_courses PROPERTY="1" PARAM="filter"/>
    </person_base>`),
  ],
  [
    "x-local://wtv/base/name.xmd",
    wrap(`<person_name_base SAMPLE="1"><lastname TYPE="string" TITLE="const=c_last"/></person_name_base>
      <doc_info_base><owner TYPE="integer"/><created TYPE="date"/></doc_info_base>`),
  ],
  [
    catalogUrl,
    wrap(`<people><person MULTIPLE="1" PRIMARY-KEY="id">
      <lastname TYPE="string"/><email TYPE="string"/><fullname TYPE="string" TITLE="const=c_full"/>
      <manager_id TYPE="integer"/>
    </person></people>`),
  ],
  ["x-local://wtv/wtv_request.xmd", wrap('<request><name TYPE="string"/></request>')],
  ["x-local://qti/assessment.xmd", wrap('<assessment><title TYPE="string"/></assessment>')],
]);
const applicationInfo = {
  default_db_name: "sample",
  ui_lang_id: "ru",
  databases: [
    {
      id: "sample",
      catalogs: [
        { id: "people", object_type: "person", form_url: catalogUrl },
        { id: "requests", object_type: "request" },
        { id: "components", object_type: "component" },
      ],
    },
  ],
  shared_docs: [
    { id: "common", url: commonUrl },
    { id: "custom_templates", url: customUrl },
  ],
};
const documents = new Map<string, XmlObject>([
  [
    commonUrl,
    {
      exchange_object_types: {
        exchange_object_type: [
          { name: "person", web_const: "c_person", form_url: personUrl },
          { name: "request", web_const: "c_request" },
          {
            name: "assessment",
            title: "i18n.t('c_assessment')",
            form_url: "x-local://qti/assessment.xmd",
          },
        ],
      },
    },
  ],
  [
    languageUrl,
    {
      items: {
        item: [
          { id: "c_last", val: "Фамилия" },
          { id: "c_full", val: "ФИО" },
          { id: "c_person", val: "Сотрудник" },
          { id: "c_request", val: "Заявка" },
        ],
      },
    },
  ],
  ["x-local://lngs/english/const.xml", { item: { id: "c_last", val: "Surname" } }],
  [
    customUrl,
    {
      person: {
        fields: {
          field: {
            name: "tab_num",
            type: "string",
            title: "Табельный номер",
            is_required: "1",
            entries: { entry: [{ value: "A" }, { value: "Б" }] },
            sheet_id: "main",
          },
        },
        sheets: { sheet: { id: "main", title: "Кадры" } },
      },
      request: {
        template_field: "request_type",
        fields: { field: { name: "shared", type: "bool", title: "Общее" } },
      },
      request_type: {
        items: {
          item: [
            {
              id: kindId,
              fields: {
                field: {
                  name: "position_name",
                  type: "string",
                  title: "Должность",
                  catalog: "positions",
                },
              },
            },
            { id: "2", fields: { field: { name: "other", type: "integer" } } },
          ],
        },
      },
    },
  ],
]);

function fixture(options: { forms?: Map<string, string>; documents?: typeof documents } = {}) {
  const formCalls: string[] = [];
  const documentCalls: string[] = [];
  const sourceForms = options.forms ?? forms;
  const sourceDocuments = options.documents ?? documents;
  const reader = new SchemaReader(
    async () => structuredClone(applicationInfo),
    async (url) => {
      formCalls.push(url);
      if (url === commonUrl) return buildXml({ common: sourceDocuments.get(url)! });
      const source = sourceForms.get(url);
      if (source === undefined) throw new Error("Fixture form is unavailable");
      return source;
    },
    async (url) => {
      documentCalls.push(url);
      const document = sourceDocuments.get(url);
      if (document === undefined) throw new Error("Fixture document is unavailable");
      return structuredClone(document);
    },
  );
  return { reader, formCalls, documentCalls };
}

test("вложенные USE и наследование сохраняют базовое происхождение основной формы и семантику каталога", async () => {
  const { reader, formCalls } = fixture();
  const result = await reader.get({ type: "person" });
  assert.equal(result.type, "person");
  assert.equal(result.catalog, "people");
  assert.equal(result.formUrl, personUrl);
  assert.deepEqual(result.notes, []);
  assert.deepEqual(
    result.fields.find((field) => field.path === "lastname"),
    {
      path: "lastname",
      type: "string",
      title: "Фамилия",
      origin: "inherited:person_base",
      query: true,
    },
  );
  assert.deepEqual(
    result.fields.find((field) => field.path === "fullname"),
    {
      path: "fullname",
      type: "string",
      title: "ФИО",
      origin: "inherited:person_base",
      computed: true,
      query: true,
    },
  );
  const manager = result.fields.find((field) => field.path === "manager_id");
  assert.equal(manager?.references, "people");
  assert.equal(manager?.required, true);
  assert.equal(manager?.origin, "own");
  assert.equal(manager?.query, true);
  assert.equal(result.fields.find((field) => field.path === "status")?.computed, true);
  assert.equal(result.fields.find((field) => field.path === "status")?.title, "Статус");
  // Название, которого нет в языковом файле, названием не считается.
  assert.equal(result.fields.find((field) => field.path === "untranslated")?.title, undefined);
  assert.equal(result.fields.find((field) => field.path === "doc_info")?.children, 3);
  // Структура, заданная базовым типом, — такая же структура, как остальные.
  assert.equal(result.fields.find((field) => field.path === "doc_info")?.type, "element");
  const codes = result.fields.find((field) => field.path === "codes");
  assert.equal(codes?.multiple, true);
  assert.equal(codes?.key, "code");
  assert.equal(result.methods, undefined);
  assert.ok(
    result.fields.every(
      (field) => !/assign|get_groups|get_courses|cached|OnCreate|DocDesc/.test(field.path),
    ),
  );
  assert.ok(result.fields.every((field) => !field.path.startsWith("doc_info.")));
  assert.equal(formCalls.filter((url) => url === "x-local://wtv/base/name.xmd").length, 1);
});

test("можно выбирать путь, глубокий поиск без учёта регистра, происхождение и повторяющиеся параметры метода", async () => {
  const { reader } = fixture();
  const children = await reader.get({ type: "person", path: "doc_info" });
  assert.deepEqual(
    children.fields.map((field) => field.path),
    ["doc_info.owner", "doc_info.created", "doc_info.comment"],
  );
  const search = await reader.get({ type: "person", search: "CREATED" });
  assert.deepEqual(
    search.fields.map((field) => field.path),
    ["doc_info.created"],
  );
  const inherited = await reader.get({ type: "person", origin: ["inherited"], search: "email" });
  assert.equal(inherited.fields.length, 1);
  assert.equal(inherited.fields[0]?.query, true);
  assert.equal(inherited.fields[0]?.computed, undefined);
  assert.equal((await reader.get({ type: "person", origin: ["own"], search: "email" })).total, 0);
  // search сужает методы; найденный метод — это не «ничего не найдено».
  const sought = await reader.get({ type: "person", include: ["methods"], search: "assign" });
  assert.deepEqual([sought.methods?.map((method) => method.name), sought.notes], [["assign"], []]);
  const methods = await reader.get({ type: "person", include: ["methods"] });
  assert.deepEqual(
    methods.methods?.find((method) => method.name === "assign"),
    { name: "assign", parameters: ["course_id", "date", "date"] },
  );
  assert.deepEqual(
    methods.methods?.find((method) => method.name === "get_groups"),
    { name: "get_groups", parameters: [] },
  );
  assert.ok(methods.methods?.some((method) => method.name === "get_courses"));
  assert.ok(
    !methods.methods?.some((method) => method.name === "fullname" || method.name === "status"),
  );
  assert.equal(
    (await reader.get({ url: personUrl, search: "lastname", language: "english" })).fields[0]
      ?.title,
    "Surname",
  );
  // Короткое имя языка — та же папка.
  assert.equal(
    (await reader.get({ url: personUrl, search: "lastname", language: "en" })).fields[0]?.title,
    "Surname",
  );
});

test("настраиваемые поля включают значения и листы; kind, переданный как записан, добавляет только свои выбранные поля", async () => {
  const { reader } = fixture();
  const custom = await reader.get({ type: "person", search: "ТАБЕЛЬНЫЙ", origin: ["custom"] });
  assert.deepEqual(custom.fields, [
    {
      path: "custom_elems.custom_elem[name=tab_num].value",
      name: "tab_num",
      type: "string",
      title: "Табельный номер",
      origin: "custom",
      required: true,
      values: ["A", "Б"],
      sheet: "Кадры",
    },
  ]);
  const missingKind = await reader.get({ type: "request" });
  assert.equal(missingKind.notes.length, 1);
  assert.match(missingKind.notes[0]!, /request_type_id/);
  assert.match(missingKind.notes[0]!, /kind/);
  assert.ok(missingKind.fields.some((field) => field.name === "shared"));
  const selected = await reader.get({ type: "request", kind: kindId, origin: ["custom"] });
  assert.deepEqual(selected.fields.map((field) => field.name).sort(), ["position_name", "shared"]);
  assert.equal(
    selected.fields.find((field) => field.name === "position_name")?.references,
    "positions",
  );
  assert.deepEqual(selected.notes, []);
  const unknown = await reader.get({ type: "request", kind: "missing" });
  assert.equal(unknown.notes.length, 1);
  assert.match(unknown.notes[0]!, /missing/);
  assert.ok(unknown.fields.some((field) => field.name === "shared"));
  assert.ok(!unknown.fields.some((field) => field.name === "position_name"));
});

test("названия типов разбирают выражения без выполнения; прочитанные переводы JSON кэшируются, непрочитанные читаются заново", async () => {
  const definitions = new Map(documents);
  definitions.set(commonUrl, {
    exchange_object_types: {
      exchange_object_type: [
        { name: "person", title: " i18n.t( 'worker' ) ", web_const: "c_request" },
        { name: "request", title: "ms_tools.get_const('c_request')" },
        { name: "component", title: "'Компонент'" },
      ],
    },
  });
  const translatedForms = new Map(forms);
  const url = "x-local://i18n/common/ru/const.json";
  translatedForms.set(url, JSON.stringify({ worker: "Сотрудник" }));
  const { reader, formCalls } = fixture({ forms: translatedForms, documents: definitions });
  assert.deepEqual(
    (await reader.types()).types.map((item) => item.title),
    ["Сотрудник", "Заявка", "Компонент"],
  );
  assert.equal((await reader.types({ search: "сотрудник" })).types[0]?.type, "person");
  assert.equal(formCalls.filter((call) => call === url).length, 1);
  const missing = fixture({ documents: definitions });
  assert.equal((await missing.reader.types()).types[0]?.title, undefined);
  await missing.reader.types();
  assert.equal(missing.formCalls.filter((call) => call === url).length, 2);
  definitions.set(commonUrl, {
    exchange_object_types: {
      exchange_object_type: { name: "person", title: "unrecognized()", web_const: "c_person" },
    },
  });
  assert.equal(
    (await fixture({ documents: definitions }).reader.types()).types[0]?.title,
    "Сотрудник",
  );
});

test("отсутствующие именованные базы добавляют по одному примечанию на тип и сохраняют поля и собственные дочерние элементы", async () => {
  const incomplete = new Map(forms);
  incomplete.set(
    personUrl,
    wrap(`<person><INHERIT TYPE="absent"/><INHERIT TYPE="absent"/>
    <group TYPE="absent"><name TYPE="string"/></group><other TYPE="another"/>
    <dynamic TYPE="variant"/><record TYPE="record"/></person>`),
  );
  const { reader } = fixture({ forms: incomplete });
  const result = await reader.get({ type: "person", search: "group" });
  assert.equal(result.fields.map((field) => field.path).join(","), "group,group.name");
  assert.equal(result.fields[0]?.children, 1);
  assert.equal(result.notes.length, 2);
  assert.match(result.notes[0]!, /absent/);
  assert.match(result.notes[1]!, /another/);
});

test("обзор типов использует метаданные подключённого сервера, локализованные названия и числа настраиваемых полей", async () => {
  const { reader } = fixture();
  const result = await reader.types({ search: "PEOPLE" });
  assert.deepEqual(result.types, [
    { type: "person", catalog: "people", title: "Сотрудник", customFields: 1 },
  ]);
  assert.equal(result.total, 1);
  assert.equal((await reader.types({ search: "сотруд" })).types[0]?.type, "person");
  assert.equal((await reader.types({ search: "request" })).types[0]?.customFields, "by kind");
  const component = (await reader.types({ search: "component" })).types[0];
  assert.equal(component?.catalog, "components");
  assert.equal(component?.title, undefined);
  const page = await reader.types({ limit: 1 });
  assert.equal(page.types.length, 1);
  assert.equal(page.nextCursor, 1);
  assert.notEqual(
    (await reader.types({ limit: 1, cursor: page.nextCursor })).types[0]?.type,
    page.types[0]?.type,
  );
});

test("формы вне обычной папки берутся из common, а необязательные сбои чтения становятся примечаниями", async () => {
  const { reader, formCalls } = fixture();
  const assessment = await reader.get({ type: "assessment" });
  assert.equal(assessment.formUrl, "x-local://qti/assessment.xmd");
  assert.equal(assessment.fields[0]?.path, "title");
  assert.ok(formCalls.includes("x-local://wtv/wtv_assessment.xmd"));
  const unavailable = new Map(documents);
  unavailable.delete(languageUrl);
  unavailable.delete(customUrl);
  const result = await fixture({ documents: unavailable }).reader.get({ type: "person" });
  assert.equal(result.notes.length, 2);
});

test("страницы схемы соблюдают числа по умолчанию и потолок 16 КиБ в UTF-8, не теряя поля", async () => {
  const many = new Map(forms);
  const fields = Array.from(
    { length: 100 },
    (_, index) => `<f${index} TYPE="string" TITLE="${"Ж🙂".repeat(80)}"/>`,
  ).join("");
  many.set("x-local://wtv/wtv_many.xmd", wrap(`<many>${fields}</many>`));
  const { reader } = fixture({ forms: many });
  const first = await reader.get({ type: "many" });
  assert.equal(first.total, 100);
  assert.ok(first.fields.length > 0 && first.fields.length < 80);
  const paths: string[] = [];
  let cursor = 0;
  for (;;) {
    const page = await reader.get({ type: "many", cursor });
    assert.ok(Buffer.byteLength(JSON.stringify(page), "utf8") <= 16 * 1024);
    paths.push(...page.fields.map((field) => field.path));
    if (page.nextCursor === undefined) break;
    assert.equal(page.nextCursor, cursor + page.fields.length);
    cursor = page.nextCursor;
  }
  assert.deepEqual(
    paths,
    Array.from({ length: 100 }, (_, index) => `f${index}`),
  );
  many.set(
    "x-local://wtv/wtv_short.xmd",
    wrap(
      `<short>${Array.from({ length: 100 }, (_, index) => `<f${index} TYPE="string"/>`).join("")}</short>`,
    ),
  );
  const short = await reader.get({ type: "short" });
  assert.equal(short.fields.length, 80);
  assert.equal(short.nextCursor, 80);
});

test("разбор форм отклоняет неверный XML и циклическое наследование, не выполняя выражения", async () => {
  for (const source of [
    "<SPXML-FORM><person></SPXML-FORM>",
    '<!DOCTYPE SPXML-FORM [<!ENTITY x SYSTEM "fixture">]><SPXML-FORM><person/></SPXML-FORM>',
    wrap(
      '<a SAMPLE="1"><INHERIT TYPE="b"/></a><b SAMPLE="1"><INHERIT TYPE="a"/></b><person><INHERIT TYPE="a"/></person>',
    ),
  ]) {
    const invalid = new Map(forms);
    invalid.set(personUrl, source);
    await assert.rejects(fixture({ forms: invalid }).reader.get({ type: "person" }));
  }
});

test("формы, язык, common и настраиваемые поля обновляются через 60 секунд и сбрасываются при invalidate", async (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const { reader, formCalls, documentCalls } = fixture({
    forms: new Map([...forms, ["x-local://i18n/common/ru/const.json", "{}"]]),
  });
  await reader.get({ type: "person" });
  await reader.types();
  const beforeForms = [...formCalls];
  const beforeDocuments = [...documentCalls];
  now += 59000;
  await reader.get({ type: "person" });
  await reader.types();
  assert.deepEqual(formCalls, beforeForms);
  assert.deepEqual(documentCalls, beforeDocuments);
  now += 1001;
  await reader.get({ type: "person" });
  await reader.types();
  assert.equal(formCalls.length, beforeForms.length * 2);
  for (const url of [languageUrl, commonUrl, customUrl])
    assert.equal([...formCalls, ...documentCalls].filter((value) => value === url).length, 2, url);
  // Явный сброс перечитывает метаданные сразу, не дожидаясь TTL.
  reader.invalidate();
  await reader.get({ type: "person" });
  assert.equal(formCalls.filter((url) => url === personUrl).length, 3);
});

test("повторные вызовы schema.get в runtime читают каждую форму и языковой файл один раз за процесс", async () => {
  const { runtime, server } = fakeRuntime(
    {
      "native.spxml2.getAppInfo": applicationInfo,
      "native.spxml2.getForm": (args) => {
        const source = forms.get(String(args.url));
        assert.ok(source, "Only handwritten forms are read");
        return source;
      },
      "native.lds.loadDoc": (args) => {
        const document = documents.get(String(args.url));
        assert.ok(document, "Only handwritten documents are read");
        const root =
          args.url === commonUrl ? "common" : args.url === customUrl ? "custom_templates" : "const";
        return { kind: "binary", bytes: Buffer.from(buildXml({ [root]: document })) };
      },
    },
    { permissions: { write: false, execute: false } },
  );
  try {
    const first = await runtime.call("schema.get", { type: "person" });
    assert.equal(first.ok, true, JSON.stringify(first.error));
    const readCount = server.calls.length;
    const second = await runtime.call("schema.get", { type: "person" });
    assert.equal(second.ok, true, JSON.stringify(second.error));
    assert.deepEqual(second.data, first.data);
    assert.equal(server.calls.length, readCount);
    assert.equal(server.calls.filter((call) => call.args.url === languageUrl).length, 1);
    for (const url of [
      personUrl,
      catalogUrl,
      "x-local://wtv/base/person.xmd",
      "x-local://wtv/base/name.xmd",
    ])
      assert.equal(server.calls.filter((call) => call.args.url === url).length, 1);
  } finally {
    await runtime.close();
  }
});

const translationsUrl = "x-local://i18n/common/ru/const.json";
/** runtime над формами и документами этого файла; адреса из down отказывают, как сервер в сбое. */
function schemaRuntime(down: Set<string>) {
  const answer = (args: Record<string, unknown>, id: string, read: () => unknown) => {
    if (down.has(String(args.url))) throw refusal(id);
    return read();
  };
  return fakeRuntime(
    {
      "native.spxml2.getAppInfo": applicationInfo,
      "native.spxml2.getForm": (args, id) =>
        answer(args, id, () => {
          if (args.url === commonUrl) return buildXml({ common: documents.get(commonUrl)! });
          if (args.url === translationsUrl) return JSON.stringify({ c_assessment: "Тест" });
          const source = forms.get(String(args.url));
          if (source === undefined) throw refusal(id);
          return source;
        }),
      "native.lds.loadDoc": (args, id) =>
        answer(args, id, () => {
          const document = documents.get(String(args.url));
          if (document === undefined) throw refusal(id);
          const root = args.url === customUrl ? "custom_templates" : "const";
          return { kind: "binary", bytes: Buffer.from(buildXml({ [root]: document })) };
        }),
    },
    { permissions: { write: false, execute: false } },
  );
}

for (const [operation, args] of [
  ["schema.get", { type: "fixture" }],
  ["objects.create", { type: "fixture", data: { name: "новый" } }],
] as const)
  test(`${operation}: после временного отказа чтения формы форма читается заново`, async () => {
    const formUrl = "x-local://wtv/wtv_fixture.xmd";
    const objectUrl = "x-local://wt_data/objects/10000000000000/29.xml";
    const directory = await mkdtemp(join(tmpdir(), "hcm-form-"));
    let down = true;
    let formReads = 0;
    let source = "";
    const script: Script = {
      "native.spxml2.getAppInfo": {
        default_db_name: "wt_data",
        databases: [{ id: "wt_data", catalogs: [{ id: "fixtures", object_type: "fixture" }] }],
      },
      "native.spxml2.getForm": (args) => {
        if (args.url !== formUrl) throw refusal("native.spxml2.getForm");
        formReads++;
        // Первый запрос попадает на временный сбой сервера, дальше сервер отвечает.
        if (down) throw refusal("native.spxml2.getForm");
        return '<SPXML-FORM><fixture><id TYPE="integer"/><name TYPE="string"/></fixture></SPXML-FORM>';
      },
      "native.lds.getNewObjectId": { ObjectID: "0x1000000000000029" },
      "native.lds.putDoc": (args) => {
        source = String(args.data);
        return { completed: true };
      },
      "native.lds.loadDoc": (args) => {
        if (args.url !== objectUrl) throw refusal("native.lds.loadDoc");
        return { kind: "binary", bytes: Buffer.from(source), contentType: "application/xml" };
      },
    };
    const { runtime } = fakeRuntime(script, { runtimeDir: directory, outputLimitBytes: 24000 });
    try {
      const failed = await runtime.call(operation, args);
      assert.equal(failed.ok, false, JSON.stringify(failed));
      assert.equal(formReads, 1);
      down = false;
      const recovered = await runtime.call(operation, args);
      assert.equal(formReads, 2, "после отказа форма должна читаться с сервера заново");
      assert.equal(recovered.ok, true, JSON.stringify(recovered));
    } finally {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

test("адрес формы из common запоминается: обычный адрес читается один раз", async () => {
  const { runtime, server } = schemaRuntime(new Set());
  try {
    for (let call = 0; call < 2; call++) {
      const result = await runtime.call("schema.get", { type: "assessment" });
      assert.equal((result.data as SchemaResult).formUrl, "x-local://qti/assessment.xmd");
    }
    const usual = "x-local://wtv/wtv_assessment.xmd";
    assert.equal(server.calls.filter((call) => call.args.url === usual).length, 1);
  } finally {
    await runtime.close();
  }
});

test("schema.types и schema.get без файла языка и настраиваемых полей не выдают ключи за заголовки, а после сбоя метаданные читаются заново", async () => {
  const down = new Set([languageUrl, translationsUrl, customUrl]);
  const { runtime, server } = schemaRuntime(down);
  const types = async (search: string) =>
    (await runtime.call("schema.types", { search })).data as SchemaTypesResult;
  const languageUnread = `Файл языка ${languageUrl} прочитать не удалось: заголовков из него в ответе нет.`;
  const customUnread =
    "Документ с настраиваемыми полями прочитать не удалось: настраиваемых полей в ответе нет.";
  try {
    const failed = await types("people");
    assert.deepEqual(
      [failed.types, failed.notes],
      [[{ type: "person", catalog: "people" }], [languageUnread, customUnread]],
    );
    // По ключу файла языка тип не находится, и пустой ответ говорит, что заголовков нет.
    const byKey = await types("c_person");
    assert.deepEqual(byKey.types, []);
    assert.equal(byKey.notes?.length, 2);
    assert.equal(byKey.notes?.[0], languageUnread);
    const person = (await runtime.call("schema.get", { type: "person" })).data as SchemaResult;
    assert.deepEqual(person.notes, [languageUnread, customUnread]);
    const titles = Object.fromEntries(person.fields.map((field) => [field.path, field.title]));
    // Заголовки из формы остаются, ключей файла языка нет.
    assert.equal(titles.manager_id, "Менеджер");
    assert.equal(titles.status, "Статус");
    assert.equal(titles.lastname, undefined);
    assert.equal(titles.untranslated, undefined);
    down.delete(translationsUrl);
    down.delete(customUrl);
    const translated = await types("assessment");
    assert.deepEqual(
      [translated.types, translated.notes],
      [[{ type: "assessment", title: "Тест", customFields: 0 }], [languageUnread]],
    );
    down.clear();
    const recovered = await types("people");
    assert.deepEqual(
      [recovered.types, recovered.notes],
      [[{ type: "person", catalog: "people", title: "Сотрудник", customFields: 1 }], undefined],
    );
    for (const [url, reads] of [
      [languageUrl, 5],
      [translationsUrl, 3],
      [customUrl, 4],
    ] as const)
      assert.equal(server.calls.filter((call) => call.args.url === url).length, reads, url);
  } finally {
    await runtime.close();
  }
});

test("schema.types: пустой поиск без настраиваемых полей не говорит о них, если файл языка прочитан", async () => {
  const { runtime } = schemaRuntime(new Set([customUrl]));
  try {
    const result = (await runtime.call("schema.types", { search: "zzz" }))
      .data as SchemaTypesResult;
    assert.deepEqual(result.types, []);
    assert.equal(result.notes?.length, 1);
    assert.ok(!result.notes?.[0]?.startsWith("Документ с настраиваемыми полями"));
  } finally {
    await runtime.close();
  }
});

test("runtime.query читает отказавшую форму каталога один раз за вызов", async () => {
  const { runtime, server } = schemaRuntime(new Set([catalogUrl]));
  server.on("native.lds.xQuery", { Data: "", EOF: "true", TotalCount: "0" });
  try {
    const result = await runtime.call("runtime.query", {
      catalog: "people",
      where: { manager_id: "0x1000000000000001" },
      order: "lastname",
      fields: ["lastname"],
    });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    assert.equal(server.calls.filter((call) => call.args.url === catalogUrl).length, 1);
  } finally {
    await runtime.close();
  }
});

test("форма каталога с необычным адресом запоминается: обычный адрес по имени каталога читается один раз", async () => {
  const staffForm = "x-local://wtv/catalogs/staff.xmd";
  const { runtime, server } = fakeRuntime(
    {
      "native.spxml2.getAppInfo": {
        default_db_name: "sample",
        databases: [{ id: "sample", catalogs: [{ id: "staff", form_url: staffForm }] }],
      },
      "native.spxml2.getForm": (args, id) => {
        if (args.url !== staffForm) throw refusal(id);
        return '<SPXML-FORM CATALOG="1"><staff><member MULTIPLE="1" PRIMARY-KEY="id"><id TYPE="integer"/></member></staff></SPXML-FORM>';
      },
      "native.lds.loadDoc": (_, id) => {
        throw refusal(id);
      },
    },
    { permissions: { write: false, execute: false } },
  );
  try {
    for (let call = 0; call < 2; call++) {
      const result = await runtime.call("schema.get", { type: "staff" });
      assert.equal((result.data as SchemaResult).formUrl, staffForm, JSON.stringify(result));
    }
    const usual = "x-local://wtv/wtv_staff.xmd";
    assert.equal(server.calls.filter((call) => call.args.url === usual).length, 1);
  } finally {
    await runtime.close();
  }
});

test("запись в runtime сбрасывает кэш метаданных, и следующий schema.get читает обновлённую форму", async () => {
  let version = 1;
  const { runtime } = fakeRuntime(
    {
      "native.spxml2.getAppInfo": {
        default_db_name: "sample",
        databases: [{ id: "sample", catalogs: [{ id: "items", object_type: "item" }] }],
      },
      "native.spxml2.getForm": () =>
        version === 1
          ? '<SPXML-FORM><item><id TYPE="integer"/><name TYPE="string"/></item></SPXML-FORM>'
          : version === 2
            ? '<SPXML-FORM><item><id TYPE="integer"/><name TYPE="string"/><added TYPE="string"/></item></SPXML-FORM>'
            : '<SPXML-FORM><item><id TYPE="integer"/><name TYPE="string"/><added TYPE="string"/><sql_added TYPE="string"/></item></SPXML-FORM>',
      "native.lds.putDoc": () => {
        version = 2;
        return { completed: true };
      },
      "native.lds.xQuery": () => {
        version = 3;
        return { Data: "", TotalCount: "0", EOF: "true" };
      },
      "native.lds.loadDoc": (_, id) => {
        throw refusal(id);
      },
    },
    { permissions: { write: true, execute: true } },
  );
  try {
    const first = (await runtime.call("schema.get", { type: "item" })).data as SchemaResult;
    assert.deepEqual(
      first.fields.map((f) => f.path),
      ["id", "name"],
    );
    const put = await runtime.call("native.lds.putDoc", {
      url: "x-local://wtv/wtv_item.xmd",
      data: "<SPXML-FORM/>",
    });
    assert.equal(put.ok, true, JSON.stringify(put));
    const second = (await runtime.call("schema.get", { type: "item" })).data as SchemaResult;
    assert.deepEqual(
      second.fields.map((f) => f.path),
      ["id", "name", "added"],
    );
    // sql:-запрос в runtime.query тоже может менять сервер и сбрасывает кэш метаданных.
    const sql = await runtime.call("runtime.query", { query: "sql: select 1" });
    assert.equal(sql.ok, true, JSON.stringify(sql));
    const third = (await runtime.call("schema.get", { type: "item" })).data as SchemaResult;
    assert.deepEqual(
      third.fields.map((f) => f.path),
      ["id", "name", "added", "sql_added"],
    );
  } finally {
    await runtime.close();
  }
});

test("schema.get в runtime подстраивает размер страницы под outputLimitBytes и не уходит в ResultStore", async () => {
  const wideFields = Array.from(
    { length: 120 },
    (_, i) => `<f${i} TYPE="string" TITLE="${"Поле ".repeat(20)}${i}"/>`,
  ).join("");
  const script = {
    "native.spxml2.getAppInfo": { default_db_name: "wt_data", databases: [] },
    "native.spxml2.getForm": wrap(
      `<wide><nested><a TYPE="string"/><b TYPE="string"/></nested>${wideFields}</wide>`,
    ),
  };
  const small = fakeRuntime(script, { outputLimitBytes: 2048 }).runtime;
  const large = fakeRuntime(script, { outputLimitBytes: 65536 }).runtime;
  try {
    const smallReply = await small.call("schema.get", { type: "wide", limit: 120 });
    assert.equal(smallReply.ok, true);
    assert.equal(smallReply.meta.truncated, undefined);
    const smallPage = smallReply.data as SchemaResult;
    assert.equal(smallPage.cutBySize, true);
    assert.equal(smallPage.fields.find((f) => f.path === "nested")?.children, 2);
    assert.ok(Buffer.byteLength(JSON.stringify(smallPage), "utf8") <= Math.floor(2048 * 0.6));

    const largeReply = await large.call("schema.get", { type: "wide", limit: 120 });
    assert.equal(largeReply.ok, true);
    assert.equal(largeReply.meta.truncated, undefined);
    const largePage = largeReply.data as SchemaResult;
    assert.ok(largePage.fields.length > smallPage.fields.length);
    assert.ok(Buffer.byteLength(JSON.stringify(largePage), "utf8") > 16 * 1024);
  } finally {
    await Promise.all([small.close(), large.close()]);
  }
});

test("пользовательский тип (x-local://udt/*): schema.get, schema.types, objects.create и objects.patch читают форму через web.pages.getForm без пробы wtv", async () => {
  const udtFormUrl = "x-local://udt/udt_cc_sample_record.xmd";
  const udcFormUrl = "x-local://udt/udc_cc_sample_records.xmd";
  const udtForm = wrap(
    `<cc_sample_record><id TYPE="integer" TITLE="ID"/><sample_code TYPE="string" TITLE="Код записи"/><state TYPE="string" TITLE="Статус"/></cc_sample_record>`,
  );
  const udcForm = wrap(
    `<cc_sample_records><cc_sample_record MULTIPLE="1" PRIMARY-KEY="id"><id TYPE="integer"/><sample_code TYPE="string"/></cc_sample_record></cc_sample_records>`,
  );
  const storedDocs = new Map<string, string>();
  const { runtime, server } = fakeRuntime(
    {
      "native.spxml2.getAppInfo": {
        default_db_name: "wt_data",
        ui_lang_id: "ru",
        databases: [
          {
            id: "wt_data",
            catalogs: [
              { id: "cc_sample_records", object_type: "cc_sample_record", form_url: udcFormUrl },
            ],
          },
        ],
        shared_docs: [{ id: "common", url: commonUrl }],
      },
      "native.spxml2.getForm": (args, id) => {
        if (args.url === commonUrl) return buildXml({ common: { exchange_object_types: {} } });
        throw refusal(id);
      },
      "web.pages.getForm": (args, id) => {
        if (args.url === udtFormUrl) return udtForm;
        if (args.url === udcFormUrl) return udcForm;
        throw refusal(id);
      },
      "native.lds.xQuery": (args) => {
        if (String(args.query).includes("doc_types"))
          return {
            Data: {
              doc_type: { object_name: "cc_sample_record", name: "Пример записи" },
            },
            TotalCount: "1",
            EOF: "true",
          };
        return { Data: {}, TotalCount: "0", EOF: "true" };
      },
      "native.lds.getNewObjectId": { ObjectID: "7350285530693512721" },
      "native.lds.putDoc": (args) => {
        storedDocs.set(String(args.url), String(args.data));
        return { PutDocResult: "true" };
      },
      "native.lds.loadDoc": (args, id) => {
        const xml = storedDocs.get(String(args.url));
        if (!xml) throw refusal(id);
        return { kind: "binary", bytes: new TextEncoder().encode(xml), contentType: "text/xml" };
      },
    },
    { permissions: { write: true, execute: false } },
  );
  try {
    // 1. schema.types подтягивает title из doc_types и находит тип по заголовку.
    const types = await runtime.call("schema.types", { search: "Пример" });
    assert.equal(types.ok, true, JSON.stringify(types));
    assert.deepEqual((types.data as SchemaTypesResult).types, [
      { type: "cc_sample_record", catalog: "cc_sample_records", title: "Пример записи" },
    ]);

    // 2. schema.get по имени типа, по каталогу и по --url читает через web.pages.getForm, без пробы wtv.
    const byType = await runtime.call("schema.get", { type: "cc_sample_record" });
    assert.equal(byType.ok, true, JSON.stringify(byType));
    const schemaByType = byType.data as SchemaResult;
    assert.equal(schemaByType.formUrl, udtFormUrl);
    assert.equal(schemaByType.catalog, "cc_sample_records");
    assert.equal(schemaByType.fields.find((f) => f.path === "sample_code")?.query, true);

    const byUrl = await runtime.call("schema.get", { url: udtFormUrl });
    assert.equal(byUrl.ok, true, JSON.stringify(byUrl));
    assert.equal((byUrl.data as SchemaResult).type, "cc_sample_record");

    const byCatalog = await runtime.call("schema.get", { type: "cc_sample_records" });
    assert.equal(byCatalog.ok, true, JSON.stringify(byCatalog));
    assert.equal((byCatalog.data as SchemaResult).formUrl, udcFormUrl);

    assert.equal(
      server.calls.some(
        (c) => c.id === "native.spxml2.getForm" && String(c.args.url).includes("cc_sample_record"),
      ),
      false,
    );
    assert.ok(server.calls.some((c) => c.id === "web.pages.getForm" && c.args.url === udtFormUrl));

    // 3. objects.create и objects.patch работают под правом write без execute.
    const created = await runtime.call("objects.create", {
      type: "cc_sample_record",
      data: { sample_code: "S-1", state: "Черновик" },
    });
    assert.equal(created.ok, true, JSON.stringify(created));
    const createdId = (created.data as { id: string }).id;
    const savedXml = [...storedDocs.values()][0] ?? "";
    assert.ok(savedXml.includes(`SPXML-FORM="${udtFormUrl}"`), savedXml);

    const patched = await runtime.call("objects.patch", {
      id: createdId,
      patch: { state: "Подписан" },
    });
    assert.equal(patched.ok, true, JSON.stringify(patched));

    const readBack = await runtime.call("objects.get", { id: createdId, fields: ["state"] });
    assert.equal(readBack.ok, true, JSON.stringify(readBack));
    assert.equal((readBack.data as { data: { state: string } }).data.state, "Подписан");
  } finally {
    await runtime.close();
  }

  // На холодном кэше прямой schema.get по url тоже идёт через web.pages.getForm.
  const cold = fakeRuntime({
    "native.spxml2.getAppInfo": {
      default_db_name: "wt_data",
      ui_lang_id: "ru",
      databases: [],
      shared_docs: [{ id: "common", url: commonUrl }],
    },
    "native.spxml2.getForm": (_, id) => {
      throw refusal(id);
    },
    "web.pages.getForm": (args, id) => {
      if (args.url === udtFormUrl) return udtForm;
      throw refusal(id);
    },
  });
  try {
    const res = await cold.runtime.call("schema.get", { url: udtFormUrl });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal((res.data as SchemaResult).type, "cc_sample_record");
    assert.ok(
      cold.server.calls.some((c) => c.id === "web.pages.getForm" && c.args.url === udtFormUrl),
    );
  } finally {
    await cold.runtime.close();
  }
});

test("schema.types дочитывает все страницы doc_types, не кэширует incomplete-отказ и узнаёт любые каталоги x-local://udt/", async () => {
  let attempt = 0;
  const { runtime, server } = fakeRuntime({
    "native.spxml2.getAppInfo": {
      default_db_name: "wt_data",
      ui_lang_id: "ru",
      databases: [
        {
          id: "wt_data",
          catalogs: [
            {
              id: "cc_items",
              object_type: "cc_item",
              form_url: "x-local://udt/catalogs/items.xmd",
            },
          ],
        },
      ],
      shared_docs: [{ id: "common", url: commonUrl }],
    },
    "native.spxml2.getForm": (args, id) => {
      if (args.url === commonUrl) return buildXml({ common: { exchange_object_types: {} } });
      throw refusal(id);
    },
    "native.lds.xQuery": (args) => {
      attempt++;
      if (attempt === 1) {
        // Пустой ответ без TotalCount (отказ SQL): кэшироваться не должен.
        return { Data: {}, EOF: "true" };
      }
      if (args.startPos === 0) {
        return {
          Data: { doc_type: [{ object_name: "other", name: "Другой" }] },
          TotalCount: "2",
          EOF: "false",
        };
      }
      return {
        Data: { doc_type: [{ object_name: "cc_item", name: "Элемент со 2-й страницы" }] },
        TotalCount: "2",
        EOF: "true",
      };
    },
  });
  try {
    const first = await runtime.call("schema.types", { search: "cc_item" });
    assert.equal(first.ok, true);
    assert.deepEqual((first.data as SchemaTypesResult).types, [
      { type: "cc_item", catalog: "cc_items" },
    ]);

    // После incomplete следующий вызов снова читает doc_types и добирает вторую страницу.
    const second = await runtime.call("schema.types", { search: "cc_item" });
    assert.equal(second.ok, true);
    assert.deepEqual((second.data as SchemaTypesResult).types, [
      { type: "cc_item", catalog: "cc_items", title: "Элемент со 2-й страницы" },
    ]);
    assert.equal(server.calls.filter((c) => c.id === "native.lds.xQuery").length, 3);
  } finally {
    await runtime.close();
  }
});

test("schema.types не запрашивает doc_types без udt-каталогов и не падает при отказе doc_types", async () => {
  const plain = fakeRuntime({
    "native.spxml2.getAppInfo": {
      default_db_name: "wt_data",
      ui_lang_id: "ru",
      databases: [
        {
          id: "wt_data",
          catalogs: [
            { id: "groups", object_type: "group", form_url: "x-local://wtv/wtv_groups.xmd" },
          ],
        },
      ],
      shared_docs: [{ id: "common", url: commonUrl }],
    },
    "native.spxml2.getForm": (args, id) => {
      if (args.url === commonUrl) return buildXml({ common: { exchange_object_types: {} } });
      throw refusal(id);
    },
  });
  const failing = fakeRuntime({
    "native.spxml2.getAppInfo": {
      default_db_name: "wt_data",
      ui_lang_id: "ru",
      databases: [
        {
          id: "wt_data",
          catalogs: [
            { id: "cc_items", object_type: "cc_item", form_url: "x-local://udt/udc_cc_items.xmd" },
          ],
        },
      ],
      shared_docs: [{ id: "common", url: commonUrl }],
    },
    "native.spxml2.getForm": (args, id) => {
      if (args.url === commonUrl) return buildXml({ common: { exchange_object_types: {} } });
      throw refusal(id);
    },
    "native.lds.xQuery": (_, id) => {
      throw refusal(id);
    },
  });
  try {
    const res1 = await plain.runtime.call("schema.types", {});
    assert.equal(res1.ok, true);
    assert.equal(
      plain.server.calls.some((c) => c.id === "native.lds.xQuery"),
      false,
    );

    const res2 = await failing.runtime.call("schema.types", {});
    assert.equal(res2.ok, true);
    assert.deepEqual((res2.data as SchemaTypesResult).types, [
      { type: "cc_item", catalog: "cc_items" },
    ]);
  } finally {
    await Promise.all([plain.runtime.close(), failing.runtime.close()]);
  }
});

test("schema.get при недоступной форме каталога отвечает UNKNOWN_TYPE без самоссылки, а при 500 по url отсылает к schema.types", async () => {
  const { runtime } = fakeRuntime({
    "native.spxml2.getAppInfo": {
      default_db_name: "wt_data",
      ui_lang_id: "ru",
      databases: [
        {
          id: "wt_data",
          catalogs: [
            { id: "broken_rows", object_type: "", form_url: "x-local://wtv/missing_catalog.xmd" },
          ],
        },
      ],
      shared_docs: [{ id: "common", url: commonUrl }],
    },
    "native.spxml2.getForm": (args, id) => {
      if (args.url === commonUrl) return buildXml({ common: { exchange_object_types: {} } });
      throw refusal(id);
    },
  });
  try {
    const brokenCatalog = await runtime.call("schema.get", { type: "broken_rows" });
    assert.equal(brokenCatalog.error?.code, "UNKNOWN_TYPE");
    assert.doesNotMatch(
      brokenCatalog.error?.hint ?? "",
      /Каталог без своего типа объекта: broken_rows/,
    );
    assert.match(brokenCatalog.error?.hint ?? "", /schema\.types/);

    const badUrl = await runtime.call("schema.get", { url: "x-local://wtv/no_such.xmd" });
    assert.equal(badUrl.error?.code, "PLATFORM_SOAP-FAULT");
    assert.match(badUrl.error?.hint ?? "", /schema\.types/);
  } finally {
    await runtime.close();
  }
});

test("schema.get не маскирует сетевые ошибки, 401/403/503 и битый XML под UNKNOWN_TYPE", async () => {
  for (const [label, formError, expectedCode] of [
    [
      "network refused",
      new WsHcmApiError("http", "HTTP-запрос не выполнен", { details: { network: "refused" } }),
      "PLATFORM_HTTP",
    ],
    ["http 503", new WsHcmApiError("http", "HTTP 503", { status: 503 }), "PLATFORM_HTTP"],
    ["http 401", new WsHcmApiError("auth", "HTTP 401", { status: 401 }), "PLATFORM_AUTH"],
    [
      "http 403",
      new WsHcmApiError("permission", "HTTP 403", { status: 403 }),
      "PLATFORM_PERMISSION",
    ],
  ] as const) {
    const { runtime } = fakeRuntime({
      "native.spxml2.getAppInfo": {
        default_db_name: "wt_data",
        ui_lang_id: "ru",
        databases: [
          {
            id: "wt_data",
            catalogs: [
              { id: "people", object_type: "person", form_url: "x-local://wtv/wtv_people.xmd" },
              {
                id: "group_collaborators",
                object_type: "",
                form_url: "x-local://wtv/wtv_group_collaborators.xmd",
              },
            ],
          },
        ],
        shared_docs: [{ id: "common", url: commonUrl }],
      },
      "native.spxml2.getForm": (args) => {
        if (args.url === commonUrl) return buildXml({ common: { exchange_object_types: {} } });
        throw formError;
      },
    });
    try {
      for (const type of ["nonexistent", "people", "group_collaborators"]) {
        const res = await runtime.call("schema.get", { type });
        assert.equal(res.error?.code, expectedCode, `${label} (${type})`);
      }
    } finally {
      await runtime.close();
    }
  }
});

test("встроенный тип binary не даёт ложной заметки, а заголовки полей раскрывают ms_tools.get_const и i18n.t", async () => {
  const fileForms = new Map(forms);
  fileForms.set(
    "x-local://wtv/wtv_file_source.xmd",
    wrap(`<file_source>
      <data TYPE="binary"/>
      <url TYPE="string" TITLE="ms_tools.get_const('c_last')"/>
      <label TYPE="string" TITLE="i18n.t('worker')"/>
      <wrapped TYPE="string" TITLE="##ms_tools.get_const('c_full')##"/>
      <missing TYPE="string" TITLE="ms_tools.get_const('c_missing')"/>
    </file_source>`),
  );
  fileForms.set("x-local://i18n/common/ru/const.json", JSON.stringify({ worker: "Сотрудник" }));
  fileForms.set("x-local://i18n/common/en/const.json", JSON.stringify({ worker: "Employee" }));
  const { reader } = fixture({ forms: fileForms });

  const ru = await reader.get({ type: "file_source" });
  assert.deepEqual(ru.notes, []);
  assert.equal(ru.fields.find((field) => field.path === "data")?.type, "binary");
  assert.equal(ru.fields.find((field) => field.path === "url")?.title, "Фамилия");
  assert.equal(ru.fields.find((field) => field.path === "label")?.title, "Сотрудник");
  assert.equal(ru.fields.find((field) => field.path === "wrapped")?.title, "ФИО");
  assert.equal(ru.fields.find((field) => field.path === "missing")?.title, undefined);

  const en = await reader.get({ type: "file_source", language: "english" });
  assert.equal(en.fields.find((field) => field.path === "url")?.title, "Surname");
  assert.equal(en.fields.find((field) => field.path === "label")?.title, "Employee");
});
