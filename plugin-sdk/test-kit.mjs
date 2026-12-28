// ============================================================================
// Mergen Scope — Plugin Author Test Kit (Node 20+)
// ============================================================================
// Generated from scripts/plugin-sdk-entry.ts and src/domain/plugin-*.ts by
// scripts/build-plugin-sdk.mjs. Do not edit by hand.
//
// WARNING: This tool executes plugin code in Node using node:vm.
// node:vm is NOT a security boundary. Never run plugins you do not trust
// with this test kit.
// ============================================================================
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
const APP_VERSION = "0.8.0";
const PLUGIN_FEATURES = ["traces", "readouts", "settings", "panel", "progress", "binary-messages", "parsers", "analyses", "exporters", "partial-readings", "trigger-markers", "skipped-readings", "stop-reading", "serial", "presets", "modes"];
const DEVICE_UPDATE_INTERVAL_MS = 100;
const DEVICE_SETTINGS_WIRE_BYTES = 48 * 1024;
function makeDeviceUpdateLimit(interval, capacity) {
  const now = performance.now.bind(performance);
  let tokens = capacity;
  let last = now();
  return () => {
    const time = now();
    const replenished = tokens + (time - last) / interval;
    tokens = replenished > capacity ? capacity : replenished;
    last = time;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}
function hasPluginFeature(feature) {
  return PLUGIN_FEATURES.some((available) => available === feature);
}
const PLUGIN_CONTRIBUTION_LIMITS = { devices: 8, parsers: 8, analyses: 16, exporters: 8, presets: 8, modes: 8 };
function makePluginVersionChecks(appVersion) {
  const { apply } = Reflect;
  const exec = RegExp.prototype.exec;
  const slice = String.prototype.slice;
  const versionPattern = /^[0-9]+\.[0-9]+\.[0-9]+$/;
  function validVersion2(value) {
    return typeof value === "string" && value.length <= 64 && apply(exec, versionPattern, [value])?.[0] === value;
  }
  function parts(value) {
    const result = ["", "", ""];
    let slot = 0;
    for (let i = 0; i < value.length; i += 1) {
      const char = value[i];
      if (char === ".") slot += 1;
      else if (slot < 3) result[slot] = (result[slot] ?? "") + char;
    }
    return result;
  }
  const current = parts(appVersion);
  function versionError2(apiVersion, minimum) {
    if (apiVersion !== 1) return "This plugin needs a newer Mergen Scope.";
    if (minimum === void 0) return void 0;
    if (!validVersion2(minimum)) return "Minimum app version must use x.y.z.";
    const required = parts(minimum);
    for (let i = 0; i < 3; i += 1) {
      const left = required[i] ?? "";
      let start = 0;
      while (start < left.length - 1 && left[start] === "0") start += 1;
      const a = apply(slice, left, [start]);
      const b = current[i] ?? "";
      if (a === b) continue;
      if (a.length > b.length || a.length === b.length && a > b) {
        return `This plugin needs Mergen Scope ${minimum} or newer.`;
      }
      break;
    }
    return void 0;
  }
  return { validVersion: validVersion2, versionError: versionError2 };
}
const MAX_PARSER_HEAD_BYTES = 64 * 1024;
const MAX_PARSER_INPUT_BYTES = 100 * 1024 * 1024;
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
function makeUtf8Fits() {
  const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
  return (text2, maxBytes) => {
    if (text2.length > maxBytes) return false;
    let bytes = 0;
    for (let i = 0; i < text2.length && bytes <= maxBytes; i += 1) {
      const code = charCodeAt(text2, i);
      if (code < 128) bytes += 1;
      else if (code < 2048) bytes += 2;
      else {
        const next = code >= 55296 && code <= 56319 ? charCodeAt(text2, i + 1) : 0;
        if (next >= 56320 && next <= 57343) {
          bytes += 4;
          i += 1;
        } else bytes += 3;
      }
    }
    return bytes <= maxBytes;
  };
}
const MAX_PROGRESS_TEXT = 120;
const PROGRESS_INTERVAL_MS = 100;
function pluginValidationError(error, fallback) {
  if (typeof error !== "object" || error === null) return fallback;
  try {
    const message = dataField(error, "message");
    return typeof message === "string" && message ? message : fallback;
  } catch {
    return fallback;
  }
}
function dataField(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return void 0;
  if (!Object.hasOwn(descriptor, "value")) throw new Error("Plugin data cannot contain accessors.");
  return descriptor.value;
}
function dataRecord(value, maxKeys = 100) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return void 0;
  const keys = Object.keys(value);
  if (keys.length > maxKeys) throw new Error("Plugin data has too many fields.");
  const clean = /* @__PURE__ */ Object.create(null);
  for (const key of keys) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new Error("Plugin data contains a reserved key.");
    }
    clean[key] = dataField(value, key);
  }
  return clean;
}
function dataArrayLength(value) {
  if (!Array.isArray(value)) return void 0;
  const length = dataField(value, "length");
  return typeof length === "number" && Number.isSafeInteger(length) && length >= 0 ? length : void 0;
}
function dataList(value, max) {
  const length = dataArrayLength(value);
  if (length === void 0 || length > max || !Array.isArray(value)) return void 0;
  const list2 = [];
  for (let i = 0; i < length; i += 1) {
    if (!Object.hasOwn(value, i)) return void 0;
    list2.push(dataField(value, i));
  }
  return list2;
}
function makeTypedArrayInspector() {
  const { apply } = Reflect;
  const { getOwnPropertyDescriptor, getPrototypeOf } = Object;
  const isView = ArrayBuffer.isView;
  const typedArrayProto = getPrototypeOf(Uint8Array.prototype);
  const buffer = getOwnPropertyDescriptor(typedArrayProto, "buffer")?.get;
  const getLength = getOwnPropertyDescriptor(typedArrayProto, "length")?.get;
  const getTag = getOwnPropertyDescriptor(typedArrayProto, Symbol.toStringTag)?.get;
  const checkBuffer = getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get;
  const validateView = Uint8Array.prototype.values;
  const prototypes = {
    Uint8Array: Uint8Array.prototype,
    Float32Array: Float32Array.prototype,
    Float64Array: Float64Array.prototype
  };
  return (value) => {
    if (!isView(value) || !buffer || !getLength || !getTag || !checkBuffer) return void 0;
    const tag = apply(getTag, value, []);
    if (tag !== "Float32Array" && tag !== "Float64Array" && tag !== "Uint8Array") return void 0;
    if (getPrototypeOf(value) !== prototypes[tag]) return void 0;
    try {
      apply(checkBuffer, apply(buffer, value, []), []);
      apply(validateView, value, []);
    } catch {
      return void 0;
    }
    const length = apply(getLength, value, []);
    return { tag, length, bytes: length * (tag === "Float32Array" ? 4 : tag === "Float64Array" ? 8 : 1) };
  };
}
const inspectPluginTypedArray = makeTypedArrayInspector();
const MAX_READOUT_ENTRIES = 40;
const MAX_READOUT_TEXT = 120;
const READOUT_KEY = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;
function makeDeviceSettingsCopy(maxBytes) {
  const { create, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, keys, prototype } = Object;
  const { apply } = Reflect;
  const { slice } = String.prototype;
  const { isFinite } = Number;
  const WasError = Error;
  return (raw, onRejected) => {
    if (typeof raw !== "object" || raw === null) throw new WasError("Settings must be an object.");
    const proto = getPrototypeOf(raw);
    if (proto !== null && proto !== prototype) throw new WasError("Settings must be a plain object.");
    const ids = keys(raw);
    if (ids.length > 40) throw new WasError("At most 40 settings can be updated at once.");
    let bytes = 0;
    const values = create(null);
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      if (id === void 0) continue;
      const descriptor = getOwnPropertyDescriptor(raw, id);
      const value = descriptor && hasOwn(descriptor, "value") ? descriptor.value : void 0;
      bytes += id.length * 2 + 8 + (typeof value === "string" ? value.length * 2 : 0);
      if (bytes > maxBytes) throw new WasError("Settings update is too large.");
      if (id.length > 64 || id === "__proto__" || id === "constructor" || id === "prototype" || !(typeof value === "boolean" || typeof value === "number" && isFinite(value) || typeof value === "string" && value.length <= 500)) {
        onRejected(apply(slice, id, [0, 64]));
        continue;
      }
      values[id] = value;
    }
    return values;
  };
}
function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function defaultFormValues(schema) {
  const values = {};
  for (const [key, field] of Object.entries(schema)) {
    if (field.kind === "readout" || field.kind === "action" || field.kind === "section") continue;
    if (key === "__proto__") continue;
    values[key] = field.defaultValue;
  }
  return values;
}
function validateFormValues(schema, values) {
  let supplied;
  try {
    if (values !== void 0 && !isPlainObject(values)) throw new Error();
    supplied = values ?? {};
  } catch {
    return { ok: false, errors: { _form: "Form settings must be an object." } };
  }
  const clean = {};
  const errors = {};
  for (const [key, field] of Object.entries(schema)) {
    if (field.kind === "readout" || field.kind === "action" || field.kind === "section") continue;
    if (key === "__proto__") continue;
    let raw;
    try {
      const stored = dataField(supplied, key);
      raw = stored === void 0 ? field.defaultValue : stored;
    } catch {
      errors[key] = `${field.title} must be a plain value.`;
      continue;
    }
    switch (field.kind) {
      case "number": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
          errors[key] = `${field.title} must be a finite number.`;
          break;
        }
        if (field.integer && !Number.isInteger(raw)) {
          errors[key] = `${field.title} must be an integer.`;
          break;
        }
        if (field.min !== void 0 && raw < field.min) {
          errors[key] = `${field.title} must be at least ${field.min}.`;
          break;
        }
        if (field.max !== void 0 && raw > field.max) {
          errors[key] = `${field.title} must be at most ${field.max}.`;
          break;
        }
        clean[key] = raw;
        break;
      }
      case "frequency": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
          errors[key] = `${field.title} must be a finite number.`;
          break;
        }
        if (raw < 0) {
          errors[key] = `${field.title} cannot be negative.`;
          break;
        }
        if (field.min !== void 0 && raw < field.min) {
          errors[key] = `${field.title} must be at least ${field.min}.`;
          break;
        }
        if (field.max !== void 0 && raw > field.max) {
          errors[key] = `${field.title} must be at most ${field.max}.`;
          break;
        }
        clean[key] = raw;
        break;
      }
      case "choice": {
        if (typeof raw !== "string" || !field.options.includes(raw)) {
          errors[key] = `${field.title} must be one of: ${field.options.join(", ")}.`;
          break;
        }
        clean[key] = raw;
        break;
      }
      case "text": {
        const max = field.maxLength ?? 120;
        if (typeof raw !== "string" || raw.length > max) {
          errors[key] = `${field.title} must be text up to ${max} characters.`;
          break;
        }
        clean[key] = raw;
        break;
      }
      case "boolean": {
        if (typeof raw !== "boolean") {
          errors[key] = `${field.title} must be true or false.`;
          break;
        }
        clean[key] = raw;
        break;
      }
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, values: clean };
}
function readoutFieldIds(schema) {
  return Object.entries(schema).filter(([, field]) => field.kind === "readout").map(([id]) => id);
}
function validateReadoutValues(value, schema) {
  let record2;
  try {
    record2 = dataRecord(value);
  } catch {
    return { ok: false, reason: "Readouts must contain plain values and valid IDs." };
  }
  if (!record2) return { ok: false, reason: "Readouts must be an object." };
  const keys = Object.keys(record2);
  if (keys.length > MAX_READOUT_ENTRIES) {
    return { ok: false, reason: `At most ${MAX_READOUT_ENTRIES} readouts can be set at once.` };
  }
  const clean = {};
  for (const key of keys) {
    const shown = key.slice(0, 64);
    if (!READOUT_KEY.test(key) || key === "__proto__") return { ok: false, reason: `Invalid readout ID "${shown}".` };
    if (schema !== void 0) {
      const field = Object.hasOwn(schema, key) ? schema[key] : void 0;
      if (field?.kind !== "readout") return { ok: false, reason: `"${shown}" is not a readout field in the panel.` };
    }
    const entry = record2[key];
    if (entry === null || typeof entry === "boolean" || typeof entry === "number" && Number.isFinite(entry)) {
      clean[key] = entry;
    } else if (typeof entry === "string" && entry.length <= MAX_READOUT_TEXT) {
      clean[key] = entry;
    } else {
      return {
        ok: false,
        reason: `Readout "${shown}" must be text up to ${MAX_READOUT_TEXT} characters, a finite number, true/false or null.`
      };
    }
  }
  return { ok: true, values: clean };
}
function invalid$1(message) {
  throw new Error(message);
}
function record$1(value, label, fields) {
  const data = dataRecord(value);
  if (!data) return invalid$1(`${label} must be an object.`);
  const unknown = fields && Object.keys(data).find((key) => !fields.includes(key));
  if (unknown !== void 0) return invalid$1(`Unknown ${label} field "${unknown.slice(0, 64)}".`);
  return data;
}
function title(value, label, max = 60) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    return invalid$1(`${label} must contain 1 to ${max} characters.`);
  }
  return value;
}
function integer(value, min, max, label) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    return invalid$1(`${label} must be an integer from ${min} to ${max}.`);
  }
  return value;
}
function number(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) return invalid$1(`${label} must be finite.`);
  return value;
}
function list$1(value, max, label) {
  return dataList(value, max) ?? invalid$1(`${label} must be a list of at most ${max} items.`);
}
function distinct(values, label) {
  if (new Set(values).size !== values.length) return invalid$1(`${label} must be distinct.`);
  return values;
}
const inputKeys = {
  frequency: ["defaultValue", "min", "max"],
  number: ["defaultValue", "min", "max", "step", "unit", "integer"],
  choice: ["defaultValue", "options"],
  boolean: ["defaultValue"],
  text: ["defaultValue", "maxLength"],
  section: []
};
function cleanInputs(value, validate) {
  const inputs = record$1(value, "inputs");
  if (Object.keys(inputs).length > 12) return invalid$1("A preset may have at most 12 inputs.");
  for (const [id, value2] of Object.entries(inputs)) {
    const field = record$1(value2, `input "${id}"`);
    const kind = field.kind;
    if (typeof kind !== "string" || !Object.hasOwn(inputKeys, kind)) return invalid$1(`Unsupported preset input kind for "${id}".`);
    record$1(field, `input "${id}"`, ["kind", "title", "help", "shownWhen", ...inputKeys[kind]]);
    if (field.shownWhen !== void 0) record$1(field.shownWhen, "shownWhen", ["field", "values"]);
  }
  return validate(inputs, "preset inputs");
}
function cleanPreset(raw, id, validate, analysisIds = []) {
  const preset = record$1(raw, "preset", ["id", "name", "description", "inputs", "requires", "layout", "markers", "analyses"]);
  const name = title(preset.name, "Name");
  const description = title(preset.description, "Description", 200);
  const inputs = preset.inputs === void 0 ? void 0 : cleanInputs(preset.inputs, validate);
  const requires = /* @__PURE__ */ Object.create(null);
  const slots = record$1(preset.requires, "requires");
  if (Object.keys(slots).length > 16) return invalid$1("A preset may require at most 16 traces.");
  for (const [slot, value] of Object.entries(slots)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(slot)) return invalid$1("Invalid required trace ID.");
    const { kind, parameter } = record$1(value, "trace requirement", ["kind", "parameter"]);
    if (kind === "network" && typeof parameter === "string" && /^S(?:[1-9]{2}|[1-9]\d?, ?[1-9]\d?)$/.test(parameter)) {
      requires[slot] = { kind, parameter };
    } else if ((kind === "spectrum" || kind === "waveform") && parameter === void 0) {
      requires[slot] = { kind };
    } else return invalid$1(`Invalid trace requirement "${slot}".`);
  }
  const traceSlot = (value) => {
    if (typeof value !== "string" || !Object.hasOwn(requires, value)) return invalid$1("Trace must name a slot in requires.");
    return value;
  };
  const layout = record$1(preset.layout, "layout", ["grid", "panes"]);
  const grid = record$1(layout.grid, "grid", ["rows", "cols"]);
  const rows = integer(grid.rows, 1, 4, "Rows");
  const cols = integer(grid.cols, 1, 4, "Columns");
  const occupied = /* @__PURE__ */ new Set();
  const panes = list$1(layout.panes, rows * cols, "Panes").map((value) => {
    const { cell: cell2, span, type, traces, view, y } = record$1(value, "pane", ["cell", "span", "type", "traces", "view", "y"]);
    const position = list$1(cell2, 2, "Pane cell");
    const r = integer(position[0], 0, rows - 1, "Cell row");
    const c = integer(position[1], 0, cols - 1, "Cell column");
    const size = span === void 0 ? [1, 1] : list$1(span, 2, "Pane span");
    const height = integer(size[0], 1, rows - r, "Pane span rows");
    const width = integer(size[1], 1, cols - c, "Pane span columns");
    for (let row = r; row < r + height; row++) {
      for (let col = c; col < c + width; col++) {
        const key = `${row},${col}`;
        if (occupied.has(key)) return invalid$1("Preset panes must not overlap.");
        occupied.add(key);
      }
    }
    if (type !== "chart" && type !== "table" && type !== "smith" && type !== "smith-inverted" && type !== "polar") {
      return invalid$1("Unsupported preset pane type.");
    }
    const refs = distinct(list$1(traces, 16, "Pane traces").map(traceSlot), "Pane traces");
    if (view !== void 0 && (view !== "swr" || type !== "chart" || refs.some((ref) => {
      const entry = requires[ref];
      if (entry?.kind !== "network") return true;
      const [row, col] = networkParameterPorts(entry.parameter);
      return row !== col;
    }))) return invalid$1("The swr view needs a chart with reflection trace slots.");
    const base = {
      cell: [r, c],
      type,
      traces: refs,
      ...view ? { view } : {},
      ...span === void 0 ? {} : { span: [height, width] }
    };
    if (y === void 0) return base;
    const range = record$1(y, "Y range", ["min", "max", "scale"]);
    const min = number(range.min, "Y minimum");
    const max = number(range.max, "Y maximum");
    if (type !== "chart" || range.scale !== "fixed" || min >= max) return invalid$1("Fixed Y range needs a chart and min below max.");
    return { ...base, y: { min, max, scale: "fixed" } };
  });
  if (!panes.length) return invalid$1("A preset needs at least one pane.");
  const markers = preset.markers === void 0 ? void 0 : list$1(preset.markers, 24, "Markers").map((value) => {
    const { trace, at, snap, label } = record$1(value, "marker", ["trace", "at", "snap", "label"]);
    if (snap !== void 0 && snap !== "nearest-sample") return invalid$1("Unsupported marker snap.");
    const base = { trace: traceSlot(trace), label: title(label, "Marker label"), ...snap === "nearest-sample" ? { snap } : {} };
    if (at === "min" || at === "max") return { ...base, at };
    if (typeof at === "number") return { ...base, at: number(at, "Marker position") };
    const { input } = record$1(at, "marker position", ["input"]);
    const field = typeof input === "string" && inputs && Object.hasOwn(inputs, input) ? inputs[input] : void 0;
    if (typeof input !== "string" || field?.kind !== "number" && field?.kind !== "frequency") {
      return invalid$1("Marker position must name a number or frequency input.");
    }
    return { ...base, at: { input } };
  });
  if (markers) distinct(markers.map((marker) => marker.label), "Marker labels");
  const analyses = preset.analyses === void 0 ? void 0 : list$1(preset.analyses, 4, "Analyses").map((value) => {
    const { analysis, trace } = record$1(value, "analysis", ["analysis", "trace"]);
    if (typeof analysis !== "string" || !analysisIds.includes(analysis)) return invalid$1("Preset analysis must name an analysis in this plugin.");
    return { analysis, trace: traceSlot(trace) };
  });
  return {
    id,
    name,
    description,
    ...inputs ? { inputs } : {},
    requires,
    layout: { grid: { rows, cols }, panes },
    ...markers ? { markers } : {},
    ...analyses ? { analyses } : {}
  };
}
function networkParameterPorts(parameter) {
  const ports = parameter.slice(1);
  const [row, col] = ports.includes(",") ? ports.split(",") : ports.split("");
  return [Number(row) - 1, Number(col) - 1];
}
const toolbarGroups = ["markers", "search", "pane", "zoom", "fit", "connect"];
function cleanMode(raw, id, presets, validate) {
  const mode = record$1(raw, "mode", ["id", "name", "show", "preset", "guide"]);
  const name = title(mode.name, "Name");
  const preset = presets.find((item) => item.id === mode.preset);
  if (!preset) return invalid$1("Mode must name a preset in this plugin.");
  const { sidebar, rightPanel, footer, toolbar } = record$1(mode.show, "show", ["sidebar", "rightPanel", "footer", "toolbar"]);
  if (typeof sidebar !== "boolean" || typeof rightPanel !== "boolean" || typeof footer !== "boolean") {
    return invalid$1("Sidebar, rightPanel and footer must each be true or false.");
  }
  const groups = distinct(list$1(toolbar, toolbarGroups.length, "Toolbar groups").map((value) => toolbarGroups.find((group) => value === group) ?? invalid$1("Unknown toolbar group.")), "Toolbar groups");
  const guide = record$1(mode.guide, "guide", ["title", "fields", "readouts"]);
  const fields = guide.fields === void 0 ? void 0 : cleanInputs(guide.fields, validate);
  for (const [key, field] of Object.entries(fields ?? {})) {
    const input = preset.inputs && Object.hasOwn(preset.inputs, key) ? preset.inputs[key] : void 0;
    if (!input || JSON.stringify(input) !== JSON.stringify(field)) return invalid$1(`Guide field "${key}" must match a preset input.`);
  }
  const readouts = distinct(list$1(guide.readouts, 12, "Guide readouts").map((label) => {
    if (typeof label !== "string" || !preset.markers?.some((marker) => marker.label === label)) {
      return invalid$1("Guide readout must name a marker label in the preset.");
    }
    return label;
  }), "Guide readouts");
  return {
    id,
    name,
    show: { sidebar, rightPanel, footer, toolbar: groups },
    preset: preset.id,
    guide: { title: title(guide.title, "Guide title"), ...fields ? { fields } : {}, readouts }
  };
}
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FIELD_ID = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;
const RESERVED_FIELDS = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype", "_form"]);
function isPlainRecord(value) {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text$1(value, max) {
  return typeof value === "string" && value.length <= max && value.trim().length > 0;
}
function optionalText(value, max) {
  return value === void 0 || typeof value === "string" && value.length <= max;
}
function finite$2(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function optionalFinite(value) {
  return value === void 0 || finite$2(value);
}
function optionalBoolean(value) {
  return value === void 0 || typeof value === "boolean";
}
const KNOWN_KINDS = "number, frequency, choice, boolean, text, section, readout or action";
function cleanField(value) {
  const record2 = dataRecord(value);
  if (!record2) return { reason: "must be an object." };
  const { kind, title: title2, help, defaultValue, unit, min, max, step, integer: integer2, options, danger, maxLength, marker } = record2;
  if (!text$1(title2, 60)) return { reason: "title must contain 1 to 60 characters." };
  if (!optionalText(help, 200)) return { reason: "help may contain at most 200 characters." };
  let shownWhen;
  if (record2.shownWhen !== void 0) {
    const condition = dataRecord(record2.shownWhen);
    const values = dataList(condition?.values, 100);
    if (typeof condition?.field !== "string" || !values?.length || !values.every((item) => typeof item === "string" || typeof item === "boolean")) {
      return { reason: "shownWhen must name a field and list its matching values." };
    }
    shownWhen = { field: condition.field, values };
  }
  const common = { title: title2, ...help !== void 0 ? { help } : {}, ...shownWhen ? { shownWhen } : {} };
  if (kind !== "number" && step !== void 0) return { reason: "step is only supported for number fields." };
  if (kind !== "number" && marker !== void 0) return { reason: "marker is only supported for number fields." };
  switch (kind) {
    case "frequency":
    case "number": {
      if (!finite$2(defaultValue)) return { reason: "defaultValue must be a finite number." };
      if (!optionalFinite(min) || !optionalFinite(max)) return { reason: "min and max must be finite numbers." };
      if (min !== void 0 && defaultValue < min || max !== void 0 && defaultValue > max) {
        return { reason: "defaultValue must lie between min and max." };
      }
      const range = {
        defaultValue,
        ...min !== void 0 ? { min } : {},
        ...max !== void 0 ? { max } : {}
      };
      if (kind === "frequency") {
        if (defaultValue < 0 || min !== void 0 && min < 0) return { reason: "frequencies cannot be negative." };
        return { field: { kind, ...common, ...range } };
      }
      if (!optionalText(unit, 40)) return { reason: "unit may contain at most 40 characters." };
      if (!optionalFinite(step) || step !== void 0 && step <= 0) return { reason: "step must be a positive number." };
      if (!optionalBoolean(integer2)) return { reason: "integer must be true or false." };
      if (integer2 && !Number.isInteger(defaultValue)) return { reason: "defaultValue must be an integer." };
      if (marker !== void 0 && marker !== "trigger-position" && marker !== "trigger-level") {
        return { reason: "marker must be 'trigger-position' or 'trigger-level'." };
      }
      if (marker === "trigger-position" && !(min !== void 0 && min >= 0 && max !== void 0 && max <= 100)) {
        return { reason: "a trigger-position marker needs min and max within 0 to 100 percent." };
      }
      return {
        field: {
          kind,
          ...common,
          ...range,
          ...unit !== void 0 ? { unit } : {},
          ...step !== void 0 ? { step } : {},
          ...integer2 !== void 0 ? { integer: integer2 } : {},
          ...marker !== void 0 ? { marker } : {}
        }
      };
    }
    case "choice": {
      const choices = dataList(options, 100);
      if (!choices?.length) {
        return { reason: "options must list 1 to 100 choices." };
      }
      if (typeof defaultValue !== "string") return { reason: "defaultValue must be one of the options." };
      const clean = /* @__PURE__ */ new Set();
      for (const option of choices) {
        if (!text$1(option, 120)) return { reason: "each option must contain 1 to 120 characters." };
        if (clean.has(option)) return { reason: "options must be distinct." };
        clean.add(option);
      }
      return clean.has(defaultValue) ? { field: { kind, ...common, defaultValue, options: [...clean] } } : { reason: "defaultValue must be one of the options." };
    }
    case "boolean":
      return typeof defaultValue === "boolean" ? { field: { kind, ...common, defaultValue } } : { reason: "defaultValue must be true or false." };
    case "section":
      return { field: { kind, ...common } };
    case "text": {
      if (maxLength !== void 0 && (!finite$2(maxLength) || !Number.isInteger(maxLength) || maxLength < 1 || maxLength > 500)) {
        return { reason: "maxLength must be an integer from 1 to 500." };
      }
      if (typeof defaultValue !== "string" || defaultValue.length > (maxLength ?? 120)) {
        return { reason: "defaultValue must be text within maxLength." };
      }
      return { field: { kind, ...common, defaultValue, ...maxLength !== void 0 ? { maxLength } : {} } };
    }
    case "readout":
      return optionalText(unit, 40) ? { field: { kind, ...common, ...unit !== void 0 ? { unit } : {} } } : { reason: "unit may contain at most 40 characters." };
    case "action":
      return optionalBoolean(danger) ? { field: { kind, ...common, ...danger !== void 0 ? { danger } : {} } } : { reason: "danger must be true or false." };
    default:
      return {
        reason: typeof kind === "string" ? `kind "${kind.slice(0, 40)}" is not supported; use ${KNOWN_KINDS}.` : `kind must be ${KNOWN_KINDS}.`
      };
  }
}
function validateFormSchema(value, form = "device panel") {
  try {
    return cleanFormSchema(value, form);
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, "Invalid plugin form.") };
  }
}
function cleanFormSchema(value, form) {
  const title2 = form === "device panel" ? "Device panel" : "Form";
  if (!isPlainRecord(value)) return { ok: false, reason: `${title2} must be an object.` };
  const schema = {};
  const ids = Object.keys(value);
  if (ids.length > 40) return { ok: false, reason: `${title2} may contain at most 40 fields.` };
  const markers = /* @__PURE__ */ new Set();
  const fieldError = (id, reason) => ({ ok: false, reason: `Invalid ${form} field "${id}": ${reason}` });
  for (const id of ids) {
    if (!FIELD_ID.test(id) || RESERVED_FIELDS.has(id)) {
      return { ok: false, reason: `Invalid device panel field ID "${id.slice(0, 64)}".` };
    }
    try {
      const checked = cleanField(dataField(value, id));
      if ("reason" in checked) return fieldError(id, checked.reason);
      if (form !== "device panel" && (checked.field.kind === "readout" || checked.field.kind === "action")) {
        return fieldError(id, `${checked.field.kind} is only supported in device panels.`);
      }
      const marker = checked.field.kind === "number" ? checked.field.marker : void 0;
      if (marker) {
        if (form !== "device panel") return fieldError(id, "marker is only supported in device panels.");
        if (markers.has(marker)) return fieldError(id, `only one field can have the ${marker} marker.`);
        markers.add(marker);
      }
      schema[id] = checked.field;
    } catch (error) {
      return fieldError(id, pluginValidationError(error, "invalid field."));
    }
  }
  for (const [id, field] of Object.entries(schema)) {
    const condition = field.shownWhen;
    if (!condition) continue;
    const target = Object.hasOwn(schema, condition.field) ? schema[condition.field] : void 0;
    if (condition.field === id || !target || target.shownWhen || target.kind !== "choice" && target.kind !== "boolean") {
      return fieldError(id, "shownWhen must refer to an unconditional choice or boolean in the same form.");
    }
    if (!condition.values.every((value2) => target.kind === "boolean" ? typeof value2 === "boolean" : typeof value2 === "string" && target.options.includes(value2))) {
      return fieldError(id, "shownWhen values must be possible values of its target field.");
    }
  }
  return { ok: true, schema };
}
const { validVersion, versionError } = makePluginVersionChecks(APP_VERSION);
const EXTENSION = /^\.[a-z0-9][a-z0-9_-]{0,19}$/i;
const PARSER_EXTENSION = /^(?:\.[a-z0-9][a-z0-9_-]{0,19})+$/i;
const MAX_PARSER_EXTENSION_LENGTH = 32;
const BLOCKED_EXTENSIONS = /* @__PURE__ */ new Set([
  ".apk",
  ".app",
  ".application",
  ".appref-ms",
  ".asp",
  ".aspx",
  ".bash",
  ".bat",
  ".cgi",
  ".cmd",
  ".com",
  ".command",
  ".cpl",
  ".csh",
  ".desktop",
  ".dll",
  ".dmg",
  ".exe",
  ".gadget",
  ".hta",
  ".htm",
  ".html",
  ".htc",
  ".inf",
  ".ins",
  ".iso",
  ".jar",
  ".js",
  ".jse",
  ".ksh",
  ".lnk",
  ".mht",
  ".mhtml",
  ".mjs",
  ".msc",
  ".msi",
  ".msp",
  ".mst",
  ".ocx",
  ".php",
  ".pif",
  ".pl",
  ".ps1",
  ".ps1xml",
  ".ps2",
  ".psc1",
  ".py",
  ".rb",
  ".reg",
  ".scf",
  ".scr",
  ".sct",
  ".sh",
  ".svg",
  ".svgz",
  ".url",
  ".vb",
  ".vbe",
  ".vbs",
  ".website",
  ".ws",
  ".wsc",
  ".wsf",
  ".wsh",
  ".xht",
  ".xhtml",
  ".xml",
  ".xsl",
  ".xslt",
  ".zsh"
]);
function reject(reason) {
  throw new Error(reason);
}
function cleanSerialMatch(value) {
  const usbId = (id) => typeof id === "number" && Number.isInteger(id) && id >= 0 && id <= 65535;
  const list2 = dataList(value, 16);
  if (!list2?.length) return reject("Serial match must list 1 to 16 USB devices.");
  return list2.map((entry) => {
    const { usbVendorId, usbProductId } = dataRecord(entry) ?? {};
    if (!usbId(usbVendorId) || usbProductId !== void 0 && !usbId(usbProductId)) {
      return reject("Serial match needs a usbVendorId and an optional usbProductId from 0 to 65535.");
    }
    return { usbVendorId, ...usbProductId !== void 0 ? { usbProductId } : {} };
  });
}
function cleanDevice(device, id) {
  const { name, note, transport: rawTransport, panel, readTimeoutMs } = device;
  const transport = dataRecord(rawTransport);
  if (!text$1(name, 60)) return reject("Device name must contain 1 to 60 characters.");
  if (!optionalText(note, 80)) return reject("Device note may contain at most 80 characters.");
  if (readTimeoutMs !== void 0 && (!finite$2(readTimeoutMs) || readTimeoutMs < 1e3 || readTimeoutMs > 6e5)) {
    return reject("Device read timeout must be from 1000 to 600000 ms.");
  }
  let cleanTransport;
  if (transport?.kind === "none") {
    cleanTransport = { kind: "none" };
  } else if (transport?.kind === "websocket") {
    const port = transport.defaultPort;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535) {
      return reject("WebSocket port must be an integer from 1024 to 65535.");
    }
    if (!optionalBoolean(transport.binary)) return reject("WebSocket binary must be true or false.");
    cleanTransport = { kind: "websocket", defaultPort: port, ...transport.binary !== void 0 ? { binary: transport.binary } : {} };
  } else if (transport?.kind === "serial") {
    const { baudRate, match } = transport;
    if (typeof baudRate !== "number" || !Number.isInteger(baudRate) || baudRate < 300 || baudRate > 12e6) {
      return reject("Serial baudRate must be an integer from 300 to 12000000.");
    }
    const filters = match === void 0 ? void 0 : cleanSerialMatch(match);
    cleanTransport = { kind: "serial", baudRate, ...filters ? { match: filters } : {} };
  } else {
    return reject("Unsupported device transport; use { kind: 'none' }, { kind: 'serial', baudRate } or { kind: 'websocket', defaultPort }.");
  }
  const checkedPanel = panel === void 0 ? void 0 : validateFormSchema(panel);
  if (checkedPanel && !checkedPanel.ok) return reject(checkedPanel.reason);
  return {
    id,
    name,
    transport: cleanTransport,
    ...note !== void 0 ? { note } : {},
    ...readTimeoutMs !== void 0 ? { readTimeoutMs } : {},
    ...checkedPanel ? { panel: checkedPanel.schema } : {}
  };
}
function cleanParser(parser, id) {
  const { name, detect } = parser;
  if (!text$1(name, 60)) return reject("Name must contain 1 to 60 characters.");
  const extensions = dataList(parser.extensions, 16);
  if (!extensions?.length || !extensions.every(
    (entry) => typeof entry === "string" && entry.length <= MAX_PARSER_EXTENSION_LENGTH && PARSER_EXTENSION.test(entry)
  )) {
    return reject("Expected 1 to 16 file extensions starting with a dot.");
  }
  const canonical = extensions.map((entry) => entry.toLowerCase());
  if (new Set(canonical).size !== canonical.length) return reject("File extensions must be distinct.");
  if (canonical.some((entry) => entry.endsWith(".json"))) return reject(".json files are Mergen Scope workspaces, so a parser cannot open them.");
  if (!optionalBoolean(detect)) return reject("Invalid detect capability.");
  return { id, name, extensions: canonical, ...detect !== void 0 ? { detect } : {} };
}
function cleanAnalysis(analysis, id) {
  const { title: title2, description, secondTrace, params } = analysis;
  if (!text$1(title2, 60)) return reject("Title must contain 1 to 60 characters.");
  if (!text$1(description, 200)) return reject("Description must contain 1 to 200 characters.");
  const accepts = dataList(analysis.accepts, 3);
  if (!accepts?.length || !accepts.every((entry) => entry === "spectrum" || entry === "waveform" || entry === "network") || new Set(accepts).size !== accepts.length) return reject("Accepts must list distinct spectrum, waveform or network kinds.");
  const secondTitle = secondTrace === void 0 ? void 0 : dataRecord(secondTrace)?.title;
  if (secondTrace !== void 0 && !text$1(secondTitle, 60)) return reject("Second trace needs a title of 1 to 60 characters.");
  const checked = params === void 0 ? void 0 : validateFormSchema(params, "analysis parameter");
  if (checked && !checked.ok) return reject(checked.reason);
  return {
    id,
    title: title2,
    description,
    accepts,
    ...typeof secondTitle === "string" ? { secondTrace: { title: secondTitle } } : {},
    ...checked ? { params: checked.schema } : {}
  };
}
function cleanExporter(exporter, id) {
  const { title: title2, fileExtension, options } = exporter;
  if (!text$1(title2, 60)) return reject("Title must contain 1 to 60 characters.");
  if (typeof fileExtension !== "string" || !EXTENSION.test(fileExtension)) return reject("Invalid file extension.");
  const extension = fileExtension.toLowerCase();
  if (BLOCKED_EXTENSIONS.has(extension)) return reject(`File extension "${fileExtension}" is not allowed.`);
  const checked = options === void 0 ? void 0 : validateFormSchema(options, "export option");
  if (checked && !checked.ok) return reject(checked.reason);
  return { id, title: title2, fileExtension: extension, ...checked ? { options: checked.schema } : {} };
}
function cleanContributions(value, kind, label, clean) {
  if (value === void 0) return void 0;
  const limit = PLUGIN_CONTRIBUTION_LIMITS[kind];
  const list2 = dataList(value, limit);
  if (!list2) return reject(`A plugin may contribute at most ${limit} ${kind} in an array.`);
  const ids = /* @__PURE__ */ new Set();
  return list2.map((entry, index) => {
    if (!isPlainRecord(entry)) return reject(`Plugin ${label.toLowerCase()} ${index + 1} must be an object.`);
    const id = dataField(entry, "id");
    if (typeof id !== "string" || !ID.test(id)) {
      return reject(`Plugin ${label.toLowerCase()} ${index + 1} needs an ID of lower-case letters, digits and hyphens.`);
    }
    if (ids.has(id)) return reject(label === "Device" ? `Plugin device ID "${id}" is used twice.` : `${label} "${id}": ID is used twice.`);
    ids.add(id);
    try {
      return clean(dataRecord(entry) ?? {}, id);
    } catch (error) {
      return reject(`${label} "${id}": ${pluginValidationError(error, "Invalid contribution.")}`);
    }
  });
}
function validatePluginManifest(value) {
  try {
    if (!isPlainRecord(value)) return reject("Plugin definition must be an object.");
    const apiVersion = dataField(value, "apiVersion");
    if (apiVersion !== 1) return reject("This plugin needs a newer Mergen Scope.");
    const minAppVersion = dataField(value, "minAppVersion");
    const incompatible = versionError(apiVersion, minAppVersion);
    if (incompatible) return reject(incompatible);
    if (Object.hasOwn(value, "permissions")) return reject("Plugin permissions are not supported yet.");
    const id = dataField(value, "id");
    const version = dataField(value, "version");
    const name = dataField(value, "name");
    const author = dataField(value, "author");
    const description = dataField(value, "description");
    const settings = dataField(value, "settings");
    const contributes = dataField(value, "contributes");
    if (typeof id !== "string" || !ID.test(id)) return reject("Invalid plugin ID.");
    if (!text$1(name, 60)) return reject("Plugin name must contain 1 to 60 characters.");
    if (!validVersion(version)) return reject("Plugin version must use x.y.z.");
    if (!text$1(author, 80)) return reject("Plugin author must contain 1 to 80 characters.");
    if (!text$1(description, 200)) return reject("Plugin description must contain 1 to 200 characters.");
    const checkedSettings = settings === void 0 ? void 0 : validateFormSchema(settings, "plugin setting");
    if (checkedSettings && !checkedSettings.ok) return reject(checkedSettings.reason);
    const lists = dataRecord(contributes);
    if (!lists) return reject("Plugin contributions must be an object.");
    const unsupported = Object.keys(lists).find((kind) => !Object.hasOwn(PLUGIN_CONTRIBUTION_LIMITS, kind));
    if (unsupported !== void 0) return reject(`Unsupported plugin contribution "${unsupported.slice(0, 120)}".`);
    const devices = cleanContributions(lists.devices, "devices", "Device", cleanDevice);
    const parsers = cleanContributions(lists.parsers, "parsers", "Parser", cleanParser);
    const analyses = cleanContributions(lists.analyses, "analyses", "Analysis", cleanAnalysis);
    const exporters = cleanContributions(lists.exporters, "exporters", "Exporter", cleanExporter);
    const validateInputs = (value2, label) => {
      const result = validateFormSchema(value2, label);
      return result.ok ? result.schema : reject(result.reason);
    };
    const presets = cleanContributions(lists.presets, "presets", "Preset", (entry, id2) => cleanPreset(entry, id2, validateInputs, analyses?.map((item) => item.id)));
    const modes = cleanContributions(lists.modes, "modes", "Mode", (entry, id2) => cleanMode(entry, id2, presets ?? [], validateInputs));
    if (!devices?.length && !parsers?.length && !analyses?.length && !exporters?.length && !presets?.length && !modes?.length) {
      return reject("A plugin must provide at least one contribution.");
    }
    return { ok: true, manifest: {
      id,
      name,
      version,
      apiVersion,
      author,
      description,
      ...typeof minAppVersion === "string" ? { minAppVersion } : {},
      ...checkedSettings ? { settings: checkedSettings.schema } : {},
      contributes: {
        ...devices ? { devices } : {},
        ...parsers ? { parsers } : {},
        ...analyses ? { analyses } : {},
        ...exporters ? { exporters } : {},
        ...presets ? { presets } : {},
        ...modes ? { modes } : {}
      }
    } };
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, "Invalid plugin definition.") };
  }
}
const STANDARD_SERIAL_BAUD_RATES = [
  9600,
  19200,
  38400,
  57600,
  115200,
  230400,
  460800,
  921600
];
function isValidSerialBaudRate(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 300 && value <= 12e6;
}
function serialBaudRateOptions(declared) {
  if (!isValidSerialBaudRate(declared) || STANDARD_SERIAL_BAUD_RATES.includes(declared)) {
    return STANDARD_SERIAL_BAUD_RATES;
  }
  return [...STANDARD_SERIAL_BAUD_RATES, declared].sort((a, b) => a - b);
}
function resolveSerialBaudRate(declared, saved) {
  const options = serialBaudRateOptions(declared);
  return isValidSerialBaudRate(saved) && options.includes(saved) ? saved : declared;
}
function isSafeKey(key) {
  return key.length > 0 && key !== "__proto__" && key !== "constructor" && key !== "prototype";
}
function isValueField(field) {
  return field.kind !== "readout" && field.kind !== "action" && field.kind !== "section";
}
function restoreFormValues(schema, saved) {
  const values = defaultFormValues(schema);
  if (!isPlainRecord(saved)) return values;
  for (const [id, field] of Object.entries(schema)) {
    if (!Object.hasOwn(values, id)) continue;
    let raw;
    try {
      raw = dataField(saved, id);
    } catch {
      continue;
    }
    if (raw === void 0) continue;
    const checked = validateFormValues({ [id]: field }, { [id]: raw });
    if (checked.ok && Object.hasOwn(checked.values, id)) {
      const validated = checked.values[id];
      if (validated !== void 0) values[id] = validated;
    }
  }
  return values;
}
function linkedSettingKeys(schema, settingsSchema) {
  if (!settingsSchema) return /* @__PURE__ */ new Set();
  const linked = /* @__PURE__ */ new Set();
  for (const [id, field] of Object.entries(schema)) {
    if (!isSafeKey(id) || !isValueField(field)) continue;
    const setting = Object.hasOwn(settingsSchema, id) ? settingsSchema[id] : void 0;
    if (setting && isValueField(setting) && setting.kind === field.kind) {
      linked.add(id);
    }
  }
  return linked;
}
function startingFormValues(schema, options = {}) {
  const values = defaultFormValues(schema);
  const { settingsSchema, settings, remembered } = options;
  const linked = linkedSettingKeys(schema, settingsSchema);
  const resolvedSettings = settingsSchema ? restoreFormValues(settingsSchema, settings) : void 0;
  const savedRecord = isPlainRecord(remembered) ? remembered : void 0;
  for (const [id, field] of Object.entries(schema)) {
    if (!Object.hasOwn(values, id)) continue;
    let candidate;
    if (linked.has(id)) {
      candidate = resolvedSettings && Object.hasOwn(resolvedSettings, id) ? resolvedSettings[id] : void 0;
    } else if (savedRecord) {
      try {
        candidate = dataField(savedRecord, id);
      } catch {
        candidate = void 0;
      }
    }
    if (candidate === void 0) continue;
    const checked = validateFormValues({ [id]: field }, { [id]: candidate });
    if (checked.ok && Object.hasOwn(checked.values, id)) {
      const validated = checked.values[id];
      if (validated !== void 0) values[id] = validated;
    }
  }
  return values;
}
function carryReplacedPanelValues(previousPanel, nextPanel, currentValues, options = {}) {
  const linked = linkedSettingKeys(nextPanel, options.settingsSchema);
  const starting = startingFormValues(nextPanel, options);
  for (const [id, field] of Object.entries(nextPanel)) {
    if (!Object.hasOwn(starting, id) || !isValueField(field)) continue;
    const previous = previousPanel && Object.hasOwn(previousPanel, id) ? previousPanel[id] : void 0;
    if (previous?.kind !== field.kind) continue;
    const current = Object.hasOwn(currentValues, id) ? currentValues[id] : void 0;
    if (current !== void 0) {
      const checked = validateFormValues({ [id]: field }, { [id]: current });
      if (checked.ok && Object.hasOwn(checked.values, id)) {
        const validated = checked.values[id];
        if (validated !== void 0) {
          starting[id] = validated;
          continue;
        }
      }
    }
    if (!linked.has(id)) {
      starting[id] = field.defaultValue;
    }
  }
  return starting;
}
function pickRememberedValues(schema, settingsSchema, values) {
  const linked = linkedSettingKeys(schema, settingsSchema);
  const picked = {};
  for (const [id, field] of Object.entries(schema)) {
    if (!isSafeKey(id) || !isValueField(field) || linked.has(id)) continue;
    if (!Object.hasOwn(values, id)) continue;
    const raw = values[id];
    const checked = validateFormValues({ [id]: field }, { [id]: raw });
    if (checked.ok && Object.hasOwn(checked.values, id)) {
      const validated = checked.values[id];
      if (validated !== void 0) picked[id] = validated;
    }
  }
  return picked;
}
const MIN_POINTS = 2;
const MAX_POINTS = 100001;
const MAX_PORTS = 16;
const MAX_NETWORK_CELLS = 1e6;
const MAX_NAME_LENGTH = 120;
const MAX_META_ENTRIES = 50;
const MAX_META_KEY_LENGTH = 120;
const MAX_META_TEXT_LENGTH = 500;
const S_PARAM_KEY_RE = /^S(?:([1-9])([1-9])|([1-9]\d?)_([1-9]\d?))$/;
const TRACE_ID = /^[a-zA-Z0-9_-]{1,40}$/;
function networkParameterKey(family, row, col) {
  return `${family}${row}${row > 9 || col > 9 ? "_" : ""}${col}`;
}
function pluginNetworkFits(ports, points) {
  return Number.isInteger(ports) && ports >= 1 && ports <= MAX_PORTS && points >= MIN_POINTS && points <= MAX_POINTS && points * ports * ports <= MAX_NETWORK_CELLS;
}
const MAX_PLUGIN_TRACE_POINTS = 1e6;
const MAX_PLUGIN_TRACES = 64;
function finite$1(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function validName(value) {
  return typeof value === "string" && value.length <= MAX_NAME_LENGTH && value.trim().length > 0;
}
function cleanMetadata(value) {
  if (value === void 0) return void 0;
  const record2 = dataRecord(value);
  if (!record2) throw new Error("Reading metadata must be an object.");
  const entries = Object.entries(record2);
  if (entries.length > MAX_META_ENTRIES) throw new Error("Reading metadata may contain at most 50 entries.");
  const result = {};
  for (const [key, entry] of entries) {
    if (key.length === 0 || key.length > MAX_META_KEY_LENGTH) {
      throw new Error("Metadata keys must contain 1 to 120 characters.");
    }
    if (typeof entry === "string" && entry.length > MAX_META_TEXT_LENGTH) {
      throw new Error(`Metadata entry '${key}' may contain at most 500 characters.`);
    }
    if (typeof entry === "string" || finite$1(entry)) {
      result[key] = entry;
    } else {
      throw new Error(`Metadata entry '${key}' must be a finite number or text up to 500 characters.`);
    }
  }
  return result;
}
function normalizeNumbers(value, min, max, increasing) {
  const view = inspectPluginTypedArray(value);
  if (view?.tag === "Uint8Array") throw new Error("Trace arrays must contain floating-point numbers.");
  const length = view?.length ?? dataArrayLength(value);
  if (length === void 0 || length < min || length > max) {
    throw new Error("Trace array length is out of bounds or does not match the other axis.");
  }
  const result = new Float64Array(length);
  let previous = -Infinity;
  if (view) {
    const values = value;
    for (let i = 0; i < length; i += 1) {
      const n = values[i];
      if (!finite$1(n) || increasing && n <= previous) throw new Error("Trace values must be finite and x must increase.");
      result[i] = n;
      previous = n;
    }
  } else if (Array.isArray(value)) {
    for (let i = 0; i < length; i += 1) {
      const n = dataField(value, i);
      if (!finite$1(n) || increasing && n <= previous) throw new Error("Trace values must be finite and x must increase.");
      result[i] = n;
      previous = n;
    }
  }
  return result;
}
function networkNumbers(value, length) {
  const view = inspectPluginTypedArray(value);
  if (view ? view.tag === "Uint8Array" || view.length !== length : !Array.isArray(value) || dataArrayLength(value) !== length) return null;
  const result = new Array(length);
  for (let i = 0; i < length; i += 1) {
    const n = view ? value[i] : dataField(value, i);
    if (!finite$1(n)) throw new Error("A network contains a non-finite number.");
    result[i] = n;
  }
  return result;
}
function normalizePluginTraces(value, maxTraces = MAX_PLUGIN_TRACES, minTraces = 1, sharedDomain = true) {
  const list2 = dataList(value, maxTraces);
  if (!list2 || list2.length < minTraces) throw new Error(`Expected ${minTraces} to ${maxTraces} traces.`);
  const traces = [];
  const ids = /* @__PURE__ */ new Set();
  let remaining = MAX_PLUGIN_TRACE_POINTS;
  for (const raw of list2) {
    const trace = dataRecord(raw);
    if (!trace) throw new Error("Trace must be an object.");
    const { id, name, domain, yUnit } = trace;
    if (typeof id !== "string" || !TRACE_ID.test(id) || ids.has(id)) {
      throw new Error("Trace IDs must be unique and contain 1 to 40 letters, digits, hyphens or underscores.");
    }
    if (!validName(name)) throw new Error(`Trace "${id}" needs a name of 1 to 120 characters.`);
    if (domain !== "frequency" && domain !== "time" || sharedDomain && traces[0] && traces[0].domain !== domain) {
      throw new Error("All traces must share one frequency or time domain.");
    }
    if (typeof yUnit !== "string" || yUnit.length > 20) throw new Error("Trace yUnit may contain at most 20 characters.");
    const y = normalizeNumbers(trace.y, 2, remaining, false);
    const uniform = dataRecord(trace.x);
    let x;
    if (uniform) {
      const { start, step } = uniform;
      if (!finite$1(start) || !finite$1(step) || step <= 0 || !Number.isFinite(start + (y.length - 1) * step)) {
        throw new Error("Uniform x needs a finite start, positive step and finite last value.");
      }
      x = new Float64Array(y.length);
      for (let i = 0, previous = -Infinity; i < y.length; i += 1) {
        const point = start + i * step;
        if (point <= previous) throw new Error("Uniform x values must be strictly increasing.");
        x[i] = point;
        previous = point;
      }
    } else {
      x = normalizeNumbers(trace.x, y.length, y.length, true);
    }
    ids.add(id);
    remaining -= y.length;
    traces.push({ id, name, domain, x, y, yUnit });
  }
  return traces;
}
function validateDeviceReading(value) {
  try {
    return validateReading(value);
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, "Invalid plugin reading.") };
  }
}
const validatePluginData = validateDeviceReading;
const MAX_SKIP_REASON_LENGTH = 120;
function skippedReading(value) {
  let record2;
  try {
    record2 = dataRecord(value);
  } catch {
    return null;
  }
  if (record2?.kind !== "skipped") return null;
  const reason = typeof record2.reason === "string" ? record2.reason.trim().slice(0, MAX_SKIP_REASON_LENGTH) : "";
  return { kind: "skipped", ...reason ? { reason } : {} };
}
function validateReading(input) {
  const value = dataRecord(input);
  if (!value) {
    return { ok: false, reason: "Device reading must be an object." };
  }
  if (value.kind === "traces") {
    if (!validName(value.name)) return { ok: false, reason: "Reading name must contain 1 to 120 characters." };
    const traces = normalizePluginTraces(value.traces);
    const meta = cleanMetadata(value.meta);
    return { ok: true, reading: { kind: "traces", name: value.name, traces, ...meta ? { meta } : {} } };
  }
  if (value.kind !== "network") {
    return { ok: false, reason: "Reading kind must be 'network' or 'traces'." };
  }
  const rawNetwork = dataRecord(value.network);
  if (!rawNetwork) {
    return { ok: false, reason: "Device reading is missing a network object." };
  }
  if (typeof rawNetwork.name !== "string" || rawNetwork.name.trim().length === 0 || rawNetwork.name.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      reason: "Network name must be a non-empty string of at most 120 characters."
    };
  }
  const name = rawNetwork.name;
  const ports = rawNetwork.ports;
  if (typeof ports !== "number" || !Number.isInteger(ports) || ports < 1 || ports > MAX_PORTS) {
    return { ok: false, reason: "Port count must be an integer from 1 to 16." };
  }
  const z0 = rawNetwork.z0;
  if (typeof z0 !== "number" || !Number.isFinite(z0) || z0 <= 0) {
    return { ok: false, reason: "Reference impedance z0 must be a positive finite number." };
  }
  const rawFreqHz = rawNetwork.freqHz;
  const frequencyCount = inspectPluginTypedArray(rawFreqHz)?.length ?? dataArrayLength(rawFreqHz);
  if (frequencyCount === void 0 || frequencyCount < MIN_POINTS || frequencyCount > MAX_POINTS) {
    return { ok: false, reason: "Frequency array must contain between 2 and 100,001 points." };
  }
  if (!pluginNetworkFits(ports, frequencyCount)) {
    return { ok: false, reason: `A ${ports}-port network may have at most ${Math.min(MAX_POINTS, Math.floor(MAX_NETWORK_CELLS / (ports * ports)))} points.` };
  }
  const badFrequencies = "Frequencies must be finite, non-negative, and strictly increasing.";
  let freqHz;
  try {
    freqHz = networkNumbers(rawFreqHz, frequencyCount);
  } catch {
    return { ok: false, reason: badFrequencies };
  }
  if (!freqHz) return { ok: false, reason: "Frequencies must be an array, Float64Array or Float32Array." };
  let prevFreq = -Infinity;
  for (const f of freqHz) {
    if (f < 0 || f <= prevFreq) return { ok: false, reason: badFrequencies };
    prevFreq = f;
  }
  const rawS = dataRecord(rawNetwork.s, MAX_PORTS * MAX_PORTS);
  if (!rawS || Object.keys(rawS).length < 1) {
    return {
      ok: false,
      reason: "Network reading must include at least one S-parameter entry."
    };
  }
  const normalizedS = {};
  for (const [key, rawEntry] of Object.entries(rawS)) {
    const entry = dataRecord(rawEntry);
    const match = S_PARAM_KEY_RE.exec(key);
    const row = Number(match?.[1] ?? match?.[3] ?? 0);
    const col = Number(match?.[2] ?? match?.[4] ?? 0);
    if (!match || row > ports || col > ports || key !== networkParameterKey("S", row, col)) {
      return {
        ok: false,
        reason: `S-parameter key '${key.slice(0, 40)}' is not valid for a ${ports}-port network.`
      };
    }
    let re;
    let im;
    try {
      re = networkNumbers(entry?.re, freqHz.length);
      im = networkNumbers(entry?.im, freqHz.length);
    } catch {
      return { ok: false, reason: `S-parameter '${key}' contains a non-finite number.` };
    }
    if (!re || !im) {
      return {
        ok: false,
        reason: `S-parameter '${key}' must have 're' and 'im' arrays matching freqHz length (${freqHz.length}).`
      };
    }
    normalizedS[key] = { re, im };
  }
  const normalizedMeta = cleanMetadata(rawNetwork.meta);
  const network = {
    name,
    ports,
    z0,
    freqHz,
    s: normalizedS,
    ...normalizedMeta !== void 0 ? { meta: normalizedMeta } : {}
  };
  return {
    ok: true,
    reading: {
      kind: "network",
      network
    }
  };
}
function validateDeviceIdentity(value) {
  let record2;
  try {
    record2 = dataRecord(value);
  } catch {
    return null;
  }
  if (!record2) return null;
  const { model, firmware, serialNumber } = record2;
  if (typeof model !== "string" || model.length > 120 || !model.trim() || firmware !== void 0 && (typeof firmware !== "string" || firmware.length > 120) || serialNumber !== void 0 && (typeof serialNumber !== "string" || serialNumber.length > 120)) {
    return null;
  }
  return {
    model,
    ...firmware !== void 0 ? { firmware } : {},
    ...serialNumber !== void 0 ? { serialNumber } : {}
  };
}
function invalid(reason) {
  throw new Error(reason);
}
function record(value) {
  return dataRecord(value) ?? invalid("Expected an object.");
}
function list(value, max) {
  return dataList(value, max) ?? invalid(`Expected a list with at most ${max} entries.`);
}
function finite(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return invalid("Expected a finite number.");
  return value;
}
function text(value, label, max = 120) {
  if (typeof value !== "string") return invalid(`${label} must be text.`);
  return value.length <= max ? value : invalid(`${label} may contain at most ${max} characters.`);
}
function cell(value, label) {
  return typeof value === "string" ? text(value, label, 500) : finite(value);
}
function analysisTable(value) {
  const { columns: headings, rows: entries } = record(value);
  const columns = list(headings, 20).map((heading) => text(heading, "Table heading"));
  const rows = list(entries, 1e3).map((row) => {
    const cells = list(row, columns.length);
    if (cells.length !== columns.length) invalid("Table rows must match the column count.");
    return cells.map((value2) => cell(value2, "Table cell"));
  });
  return { columns, rows };
}
function validateAnalysisResult(input) {
  try {
    const { values, table, marks, bands, checks, traces, note } = record(input);
    const result = {
      ...values !== void 0 ? { values: list(values, 40).map((entry) => {
        const { label, value, unit } = record(entry);
        return { label: text(label, "Value label"), value: cell(value, "Analysis value"), ...unit !== void 0 ? { unit: text(unit, "Value unit") } : {} };
      }) } : {},
      ...table !== void 0 ? { table: analysisTable(table) } : {},
      ...marks !== void 0 ? { marks: list(marks, 50).map((entry) => {
        const { x, label } = record(entry);
        return { x: finite(x), ...label !== void 0 ? { label: text(label, "Mark label") } : {} };
      }) } : {},
      ...bands !== void 0 ? { bands: list(bands, 20).map((entry) => {
        const { from, to, label } = record(entry);
        const start = finite(from);
        const end = finite(to);
        if (start > end) invalid("Band start must not exceed its end.");
        return { from: start, to: end, ...label !== void 0 ? { label: text(label, "Band label") } : {} };
      }) } : {},
      ...checks !== void 0 ? { checks: list(checks, 20).map((entry) => {
        const { label, status, detail } = record(entry);
        if (status !== "pass" && status !== "fail" && status !== "unknown") return invalid("Invalid check status.");
        return { label: text(label, "Check label"), status, ...detail !== void 0 ? { detail: text(detail, "Check detail") } : {} };
      }) } : {},
      ...traces !== void 0 ? { traces: normalizePluginTraces(traces, 8, 0, false) } : {},
      ...note !== void 0 ? { note: typeof note === "string" && note.length <= 500 ? note : invalid("Analysis note may contain at most 500 characters.") } : {}
    };
    return { ok: true, value: result };
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, "Invalid analysis result.") };
  }
}
const utf8Fits = makeUtf8Fits();
const MAX_EXPORT_FILE_NAME = 1e3;
function validateExportResult(input) {
  try {
    const { data, fileName } = record(input);
    if (fileName !== void 0 && typeof fileName !== "string") return invalid("Export file name must be text.");
    if (fileName !== void 0 && fileName.length > MAX_EXPORT_FILE_NAME) {
      return invalid(`Export file name may contain at most ${MAX_EXPORT_FILE_NAME} characters.`);
    }
    if (typeof data === "string") {
      if (!utf8Fits(data, MAX_EXPORT_BYTES)) return invalid("Export data exceeds 64 MiB.");
      return { ok: true, value: { data, ...fileName !== void 0 ? { fileName } : {} } };
    }
    const view = inspectPluginTypedArray(data);
    if (view?.tag !== "Uint8Array") return invalid("Export data must be text or a Uint8Array.");
    if (view.bytes > MAX_EXPORT_BYTES) return invalid("Export data exceeds 64 MiB.");
    const bytes = new Uint8Array(view.length);
    bytes.set(data);
    return { ok: true, value: { data: bytes, ...fileName !== void 0 ? { fileName } : {} } };
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, "Invalid export result.") };
  }
}
function validateDetectResult(input) {
  return typeof input === "boolean" ? { ok: true, value: input } : { ok: false, reason: "Parser detection must return true or false." };
}
function validatePluginProgress(fraction, text2) {
  if (fraction !== null && (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1)) return void 0;
  if (text2 !== void 0 && (typeof text2 !== "string" || text2.length > MAX_PROGRESS_TEXT)) return void 0;
  return { fraction, ...text2 !== void 0 ? { text: text2 } : {} };
}
const checkWithSignal = /* @__PURE__ */ Symbol("checkWithSignal");
const DEFAULT_READ_TIMEOUT_MS = 3e4;
const DEFAULT_MIN_INTERVAL_MS = 100;
const CLOSE_TIMEOUT_MS = 1500;
const CHECK_TIMEOUT_MS = 2e3;
const CONTINUOUS_PROGRESS_DELAY_MS = 300;
const MAX_PENDING_UPDATES = 8;
const PARTIAL_INTERVAL_MS = 100;
const copyDeviceSettings = makeDeviceSettingsCopy(DEVICE_SETTINGS_WIRE_BYTES);
function checkErrors(error) {
  return error !== null && error.trim() !== "" ? { _form: error } : {};
}
function withCheckTimeout(check, signal) {
  return new Promise((resolve2, reject2) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      cleanup();
      resolve2({});
    };
    const timer = setTimeout(() => {
      cleanup();
      reject2(new Error("Device settings check timed out after 2000 ms."));
    }, CHECK_TIMEOUT_MS);
    signal.addEventListener("abort", cancel, { once: true });
    check.then((error) => {
      cleanup();
      try {
        resolve2(checkErrors(error));
      } catch (invalid2) {
        reject2(invalid2);
      }
    }, (error) => {
      cleanup();
      reject2(error);
    });
    if (signal.aborted) cancel();
  });
}
function isNoneDevice(device) {
  return device.transport.kind === "none";
}
function isSerialDevice(device) {
  return device.transport.kind === "serial";
}
function isWebSocketDevice(device) {
  return device.transport.kind === "websocket";
}
function isSerialLink(link) {
  return link !== null && "readUntil" in link;
}
function isMessageLink(link) {
  return link !== null && "send" in link;
}
function errorMessage(error) {
  return error instanceof Error && error.message ? error.message : String(error);
}
function firstFormError(errors) {
  const first = Object.values(errors)[0];
  return first ?? "Invalid device settings.";
}
function withCloseTimeout(closeFn) {
  return new Promise((resolve2) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve2();
    };
    const timer = setTimeout(finish, CLOSE_TIMEOUT_MS);
    try {
      Promise.resolve(closeFn()).then(finish, finish);
    } catch {
      finish();
    }
  });
}
async function connectDeviceSession(device, link, parts) {
  if (isNoneDevice(device)) {
    const ctx = { link: null, ...parts };
    return device.connect(ctx);
  }
  if (isSerialDevice(device)) {
    if (!isSerialLink(link)) {
      throw new Error("Serial transport did not provide a serial link.");
    }
    const ctx = { link, ...parts };
    return device.connect(ctx);
  }
  if (isWebSocketDevice(device)) {
    if (!isMessageLink(link)) {
      throw new Error("WebSocket transport did not provide a message link.");
    }
    const ctx = { link, ...parts };
    return device.connect(ctx);
  }
  throw new Error("Unsupported device transport.");
}
function createDeviceRunner(options) {
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  let epoch = 0;
  let runSeq = 0;
  let phase = "idle";
  let session = null;
  let openedLink = null;
  const closePromises = /* @__PURE__ */ new WeakMap();
  const linkClosePromises = /* @__PURE__ */ new WeakMap();
  let controller = null;
  let identity = void 0;
  let panel = void 0;
  let currentSettings = {};
  let requestedSettings = {};
  let rememberedSettings = options.earlierSettings ?? {};
  let resolvedPluginSettings = Object.freeze(
    restoreFormValues(options.pluginSettingsSchema ?? {}, options.pluginSettings)
  );
  let readouts = {};
  let checkController = null;
  let callingCheck = false;
  let checkPending = false;
  let pauseRequested = false;
  let readingInFlight = false;
  let measuring = false;
  let readStop = null;
  let nextPartialAt = -Infinity;
  let warnedPartial = false;
  let drawMs = 0;
  let hasProgress = false;
  let lastProgress = -Infinity;
  let progressTimer;
  let latestProgress;
  let readStartedAt = 0;
  let updates = [];
  let applyingUpdates;
  let userRevision = 0;
  const fieldRevisions = /* @__PURE__ */ new Map();
  let warnedUpdateRate = false;
  let warnedCheckUpdate = false;
  let withinUpdateLimit = makeDeviceUpdateLimit(DEVICE_UPDATE_INTERVAL_MS, MAX_PENDING_UPDATES);
  let panelKnown = false;
  let panelNeedsCheck = false;
  function clearProgress() {
    clearTimeout(progressTimer);
    progressTimer = void 0;
    latestProgress = void 0;
    if (hasProgress) options.onProgress?.(void 0);
    hasProgress = false;
    lastProgress = -Infinity;
  }
  function endReadProgress() {
    if (phase !== "continuous" || !hasProgress || !latestProgress) {
      clearProgress();
      return;
    }
    latestProgress = void 0;
    lastProgress = -Infinity;
  }
  let intervalTimer = null;
  let intervalResolve = null;
  function getPhase() {
    return phase;
  }
  function emitStatus(next) {
    if (phase === "continuous" && next.phase !== "continuous") clearProgress();
    phase = next.phase;
    options.onStatus(next);
  }
  function connectedStatus(nextPhase) {
    return {
      phase: nextPhase,
      ...identity !== void 0 ? { identity } : {},
      ...panel !== void 0 ? { panel } : {},
      ...pauseRequested && (nextPhase === "continuous" || nextPhase === "reading") ? { stopping: true } : {},
      actionHandler: typeof session?.action === "function"
    };
  }
  function readyStatus() {
    return connectedStatus("ready");
  }
  function setPending(pending) {
    if (checkPending === pending) return;
    checkPending = pending;
    options.onSettingsPending?.(pending);
  }
  function emitReadouts(next) {
    const keys = Object.keys(next);
    const same = keys.length === Object.keys(readouts).length && keys.every((key) => Object.hasOwn(readouts, key) && readouts[key] === next[key]);
    readouts = next;
    if (!same) options.onReadouts?.(next);
  }
  function clearReadouts() {
    emitReadouts({});
  }
  function applyReadouts(myEpoch, raw) {
    if (myEpoch !== epoch || phase === "error" || phase === "idle") return;
    const checked = validateReadoutValues(raw, phase === "connecting" ? void 0 : panel ?? {});
    if (!checked.ok) {
      options.onLog?.(`Ignored readout update: ${checked.reason}`);
      return;
    }
    const next = { ...readouts };
    for (const [key, value] of Object.entries(checked.values)) {
      if (value === null) delete next[key];
      else next[key] = value;
    }
    emitReadouts(next);
  }
  function clearIntervalWait() {
    if (intervalTimer !== null) {
      clearTimeout(intervalTimer);
      intervalTimer = null;
    }
    if (intervalResolve !== null) {
      const resolve2 = intervalResolve;
      intervalResolve = null;
      resolve2();
    }
  }
  function closeSessionTargetOnce(target) {
    if (!target) {
      return Promise.resolve();
    }
    const existing = closePromises.get(target);
    if (existing) {
      return existing;
    }
    const promise = withCloseTimeout(() => target.close());
    closePromises.set(target, promise);
    return promise;
  }
  function closeLinkTargetOnce(target) {
    if (!target) {
      return Promise.resolve();
    }
    const existing = linkClosePromises.get(target);
    if (existing) {
      return existing;
    }
    const promise = withCloseTimeout(() => target.close());
    linkClosePromises.set(target, promise);
    return promise;
  }
  async function closeTargetOnce(targetSession, targetLink) {
    await closeSessionTargetOnce(targetSession);
    await closeLinkTargetOnce(targetLink);
  }
  function checkValues(values, signal) {
    let result;
    callingCheck = true;
    try {
      result = session?.[checkWithSignal] ? session[checkWithSignal](values, signal) : session?.check?.(values) ?? null;
    } finally {
      callingCheck = false;
    }
    return result === null || typeof result === "string" ? checkErrors(result) : withCheckTimeout(Promise.resolve(result), signal);
  }
  function cancelCheck() {
    checkController?.abort();
    checkController = null;
    setPending(false);
  }
  function gateSettings(candidate, onAccepted, deviceCheck) {
    if (!session || !controller || controller.signal.aborted) return;
    if (!deviceCheck) requestedSettings = candidate;
    cancelCheck();
    const check = new AbortController();
    checkController = check;
    const myEpoch = epoch;
    const isCurrent = () => myEpoch === epoch && !check.signal.aborted && checkController === check;
    const fail = (error) => {
      if (isCurrent()) return transitionToError(myEpoch, errorMessage(error), "settings");
    };
    const finish = (errors, values) => {
      if (!isCurrent()) return;
      checkController = null;
      setPending(false);
      if (updates.length > 0) queueMicrotask(() => {
        void flushUpdates();
      });
      if (deviceCheck) {
        deviceCheck(errors, values);
        return;
      }
      if (Object.keys(errors).length > 0) {
        options.onSettingsErrors?.(errors);
        if (onAccepted) emitStatus({ ...readyStatus(), error: firstFormError(errors) });
      } else if (values !== void 0) {
        currentSettings = values;
        panelNeedsCheck = false;
        options.onSettingsErrors?.({});
        onAccepted?.();
      }
    };
    try {
      const validation = validateFormValues(panel ?? {}, candidate);
      if (!validation.ok) {
        finish(validation.errors);
        return;
      }
      const errors = checkValues(validation.values, check.signal);
      if (errors instanceof Promise) {
        setPending(true);
        return errors.then((result) => finish(result, validation.values), fail);
      }
      finish(errors, validation.values);
    } catch (error) {
      return fail(error);
    }
  }
  function recordUserEdit(settings) {
    userRevision += 1;
    for (const id of Object.keys(panel ?? {})) {
      if (requestedSettings[id] !== settings[id]) fieldRevisions.set(id, userRevision);
    }
    if (panel) {
      const picked = pickRememberedValues(panel, options.pluginSettingsSchema, settings);
      if (Object.keys(picked).length > 0) {
        rememberedSettings = { ...rememberedSettings, ...picked };
      }
    }
  }
  function enqueueUpdate(myEpoch, type, raw) {
    if (myEpoch !== epoch || controller?.signal.aborted || phase === "error" || phase === "idle") return;
    if (callingCheck) {
      if (!warnedCheckUpdate) options.onLog?.("Ignored device settings or panel updates during check.");
      warnedCheckUpdate = true;
      return;
    }
    if (updates.length >= MAX_PENDING_UPDATES || !withinUpdateLimit()) {
      if (!warnedUpdateRate) options.onLog?.("Ignored device updates sent too often.");
      warnedUpdateRate = true;
      return;
    }
    if (type === "panel") {
      const checked = validateFormSchema(raw);
      if (!checked.ok) {
        options.onLog?.(`Ignored device panel update: ${checked.reason}`);
        return;
      }
      updates.push({ type, schema: checked.schema });
    } else {
      try {
        let rejected = "";
        const values = copyDeviceSettings(raw, (id) => {
          rejected += ` "${id}"`;
        });
        if (rejected) options.onLog?.(`Ignored invalid device settings:${rejected}.`);
        if (Object.keys(values).length === 0) return;
        updates.push({ type, values, userRevision });
      } catch (error) {
        options.onLog?.(`Ignored device settings update: ${pluginValidationError(error, "Invalid settings.")}`);
        return;
      }
    }
    if (phase !== "connecting") queueMicrotask(() => {
      void flushUpdates();
    });
  }
  async function applyDeviceSettings(update, myEpoch) {
    const edits = {};
    for (const [id, value] of Object.entries(update.values)) {
      if ((fieldRevisions.get(id) ?? 0) > update.userRevision) continue;
      const field = panel && Object.hasOwn(panel, id) ? panel[id] : void 0;
      if (!field || field.kind === "readout" || field.kind === "action" || field.kind === "section") {
        options.onLog?.(`Ignored unknown device setting "${id}".`);
        continue;
      }
      const checked = validateFormValues({ [id]: field }, { [id]: value });
      if (!checked.ok) {
        options.onLog?.(`Ignored device setting "${id}": ${firstFormError(checked.errors)}`);
        continue;
      }
      if (currentSettings[id] !== value || requestedSettings[id] !== value) edits[id] = value;
    }
    const ids = Object.keys(edits);
    if (ids.length === 0) return;
    function check(values) {
      let result;
      return Promise.resolve(gateSettings(values, void 0, (errors, normalized) => {
        result = { errors, values: normalized };
      })).then(() => result);
    }
    const startRevision = userRevision;
    const base = panelNeedsCheck ? requestedSettings : currentSettings;
    let accepted = { ...base, ...edits };
    const batch = await check(accepted);
    if (myEpoch !== epoch || controller?.signal.aborted) return;
    if (startRevision !== userRevision) {
      updates.unshift(update);
      return;
    }
    if (!batch) {
      if (checkController || readingInFlight) updates.unshift(update);
      return;
    }
    const applied = {};
    if (batch.values && Object.keys(batch.errors).length === 0) {
      accepted = { ...batch.values };
      Object.assign(applied, edits);
    } else {
      accepted = { ...base };
      for (const [id, value] of Object.entries(edits)) {
        const candidate = { ...accepted, [id]: value };
        const result = ids.length === 1 ? batch : await check(candidate);
        if (myEpoch !== epoch || controller?.signal.aborted) return;
        if (startRevision !== userRevision) {
          updates.unshift(update);
          return;
        }
        if (!result) return;
        if (!result.values || Object.keys(result.errors).length > 0) {
          options.onLog?.(`Ignored device setting "${id}": ${firstFormError(result.errors).slice(0, 300)}`);
        } else {
          accepted = { ...result.values };
          applied[id] = value;
        }
      }
    }
    if (Object.keys(applied).length === 0) return;
    const otherSettingsDiffer = Object.keys(accepted).some((id) => !Object.hasOwn(applied, id) && requestedSettings[id] !== accepted[id]);
    currentSettings = accepted;
    panelNeedsCheck = false;
    requestedSettings = { ...requestedSettings, ...applied };
    options.onSettings?.(requestedSettings);
    if (otherSettingsDiffer) await gateSettings(requestedSettings);
    else options.onSettingsErrors?.({});
  }
  function replacePanel(next) {
    const values = carryReplacedPanelValues(panel, next, requestedSettings, {
      settingsSchema: options.pluginSettingsSchema,
      settings: resolvedPluginSettings,
      remembered: rememberedSettings
    });
    panel = next;
    panelNeedsCheck = true;
    requestedSettings = values;
    if (phase !== "connecting") pruneReadouts();
    options.onSettings?.(values);
    if (phase === "ready" || phase === "continuous") emitStatus(connectedStatus(phase));
    return gateSettings(values);
  }
  function pruneReadouts() {
    const readoutIds = new Set(readoutFieldIds(panel ?? {}));
    emitReadouts(Object.fromEntries(Object.entries(readouts).filter(([id]) => readoutIds.has(id))));
  }
  function flushUpdates() {
    const canApply = (next) => next?.type === "panel" ? !readingInFlight : Boolean(next && !checkController);
    if (applyingUpdates || !canApply(updates[0]) || !panelKnown || phase === "error" || phase === "idle" || controller?.signal.aborted) return applyingUpdates;
    const myEpoch = epoch;
    applyingUpdates = Promise.resolve().then(async () => {
      while (myEpoch === epoch && !controller?.signal.aborted) {
        const next = updates[0];
        if (!next || !canApply(next)) break;
        updates.shift();
        if (next.type === "panel") await replacePanel(next.schema);
        else await applyDeviceSettings(next, myEpoch);
      }
    }).finally(() => {
      if (myEpoch === epoch) {
        applyingUpdates = void 0;
        if (updates.length > 0) queueMicrotask(() => {
          void flushUpdates();
        });
      }
    });
    return applyingUpdates;
  }
  async function transitionToError(myEpoch, message, errorKind) {
    if (myEpoch !== epoch || phase === "error" || phase === "idle") return;
    const failedSession = session;
    const failedLink = openedLink;
    runSeq += 1;
    clearIntervalWait();
    cancelCheck();
    controller?.abort();
    updates = [];
    clearProgress();
    clearReadouts();
    emitStatus({
      phase: "error",
      ...identity !== void 0 ? { identity } : {},
      ...panel !== void 0 ? { panel } : {},
      error: message,
      errorKind
    });
    await closeTargetOnce(failedSession, failedLink);
  }
  async function executeRead(settingsSnapshot, myEpoch, signal) {
    if (!session || myEpoch !== epoch || signal.aborted || getPhase() === "error") {
      return false;
    }
    const timeoutMs = options.device.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    let timeoutId = null;
    let timedOut = false;
    let onAbort;
    const stop = new AbortController();
    readStop = stop;
    const endWithoutReading = (reason) => {
      drawMs = 0;
      options.onNoReading?.(stop.signal.aborted ? null : reason);
      return true;
    };
    const startedAt = Date.now();
    readStartedAt = performance.now();
    try {
      measuring = true;
      const readPromise = session.read(settingsSnapshot, { signal: stop.signal });
      readPromise.catch(() => void 0);
      const timeoutPromise = new Promise((_resolve, reject2) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject2(new Error(`Device read timed out after ${timeoutMs} ms.`));
        }, timeoutMs);
      });
      const abortPromise = new Promise((_resolve, reject2) => {
        onAbort = () => {
          reject2(new Error("Device read cancelled."));
          stop.abort();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const rawReading = await Promise.race([readPromise, timeoutPromise, abortPromise]);
      if (myEpoch === epoch) measuring = false;
      if (myEpoch !== epoch || signal.aborted || getPhase() === "error") {
        return false;
      }
      const skipped = skippedReading(rawReading);
      if (skipped) return endWithoutReading(skipped.reason ?? "No new data");
      const checked = validateDeviceReading(rawReading);
      if (!checked.ok) {
        if (stop.signal.aborted) return endWithoutReading(null);
        await transitionToError(myEpoch, checked.reason, "read");
        return false;
      }
      options.onReadComplete?.(Date.now() - startedAt);
      const shownAt = performance.now();
      const shown = options.onReading(checked.reading);
      drawMs = performance.now() - shownAt;
      await shown;
      if (myEpoch !== epoch || signal.aborted || getPhase() === "error") {
        return false;
      }
      return true;
    } catch (error) {
      if (timedOut) {
        await transitionToError(myEpoch, errorMessage(error), "read");
        return false;
      }
      if (myEpoch !== epoch || signal.aborted || getPhase() === "error") {
        return false;
      }
      if (stop.signal.aborted) return endWithoutReading(null);
      await transitionToError(myEpoch, errorMessage(error), "read");
      return false;
    } finally {
      if (readStop === stop) readStop = null;
      if (onAbort) signal.removeEventListener("abort", onAbort);
      if (myEpoch === epoch) {
        measuring = false;
        endReadProgress();
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    }
  }
  async function runContinuous(myEpoch, myRunSeq, signal) {
    try {
      while (myEpoch === epoch && myRunSeq === runSeq && !signal.aborted && phase === "continuous") {
        if (panelNeedsCheck) {
          const pendingUpdates2 = flushUpdates();
          if (pendingUpdates2) await pendingUpdates2;
          if (myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== "continuous") return;
          if (panelNeedsCheck) {
            emitStatus(readyStatus());
            return;
          }
        }
        const startedAt = Date.now();
        readingInFlight = true;
        let ok = false;
        try {
          ok = await executeRead(currentSettings, myEpoch, signal);
        } finally {
          if (myEpoch === epoch) {
            readingInFlight = false;
          }
        }
        if (!ok || myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== "continuous") {
          return;
        }
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== "continuous") return;
        if (pauseRequested) {
          emitStatus(readyStatus());
          return;
        }
        const pause = (ms) => new Promise((resolve2) => {
          intervalResolve = resolve2;
          intervalTimer = setTimeout(() => {
            intervalTimer = null;
            intervalResolve = null;
            resolve2();
          }, ms);
        });
        const delay = Math.max(0, minIntervalMs - (Date.now() - startedAt), drawMs);
        const dueAt = performance.now() + delay;
        await pause(delay);
        const late = performance.now() - dueAt;
        if (late > 50 && myEpoch === epoch && myRunSeq === runSeq && !signal.aborted && phase === "continuous" && !pauseRequested) await pause(late);
        if (myEpoch !== epoch || myRunSeq !== runSeq || signal.aborted || phase !== "continuous" || pauseRequested) {
          return;
        }
      }
    } catch (error) {
      if (myEpoch === epoch && !signal.aborted && phase !== "error") {
        await transitionToError(myEpoch, errorMessage(error), "read");
      }
    }
  }
  async function executeAction(id, title2, settingsSnapshot, myEpoch, signal) {
    const handler = session?.action;
    if (!session || !handler || myEpoch !== epoch || signal.aborted) return;
    const timeoutMs = options.device.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    let timeoutId = null;
    let onAbort;
    try {
      const running = Promise.resolve(handler.call(session, id, settingsSnapshot));
      running.catch(() => void 0);
      const timeout = new Promise((_resolve, reject2) => {
        timeoutId = setTimeout(
          () => reject2(new Error(`Device action "${title2}" timed out after ${timeoutMs} ms.`)),
          timeoutMs
        );
      });
      const cancelled = new Promise((_resolve, reject2) => {
        onAbort = () => reject2(new Error("Device action cancelled."));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      await Promise.race([running, timeout, cancelled]);
    } catch (error) {
      if (myEpoch === epoch && !signal.aborted && getPhase() !== "error") {
        await transitionToError(myEpoch, errorMessage(error), "action");
      }
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      if (myEpoch === epoch) clearProgress();
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }
  return {
    async connect() {
      if (phase === "connecting" || phase === "ready" || phase === "reading" || phase === "continuous" || phase === "action") {
        return;
      }
      epoch += 1;
      runSeq += 1;
      const myEpoch = epoch;
      clearIntervalWait();
      cancelCheck();
      controller?.abort();
      const nextController = new AbortController();
      controller = nextController;
      const signal = nextController.signal;
      session = null;
      openedLink = null;
      identity = void 0;
      panel = void 0;
      currentSettings = {};
      requestedSettings = {};
      rememberedSettings = options.earlierSettings ?? {};
      resolvedPluginSettings = Object.freeze(
        restoreFormValues(options.pluginSettingsSchema ?? {}, options.pluginSettings)
      );
      panelKnown = false;
      panelNeedsCheck = false;
      updates = [];
      applyingUpdates = void 0;
      fieldRevisions.clear();
      userRevision = 0;
      warnedCheckUpdate = false;
      warnedUpdateRate = false;
      withinUpdateLimit = makeDeviceUpdateLimit(DEVICE_UPDATE_INTERVAL_MS, MAX_PENDING_UPDATES);
      pauseRequested = false;
      readingInFlight = false;
      clearReadouts();
      emitStatus({ phase: "connecting" });
      let localLink = null;
      let localSession = null;
      const onLost = (reason) => {
        if (myEpoch !== epoch || phase === "error" || phase === "idle") return;
        const msg = reason.trim() || "Device connection was lost.";
        void transitionToError(myEpoch, msg, "connection");
      };
      const onFailure = (reason) => {
        if (myEpoch !== epoch || phase === "error" || phase === "idle") return;
        const msg = (typeof reason === "string" ? reason.trim() : "") || "The device plugin failed.";
        void transitionToError(myEpoch, msg, "plugin");
      };
      let step = "connection";
      try {
        const declared = options.device.transport;
        const transport = declared.kind === "serial" ? { ...declared, baudRate: resolveSerialBaudRate(declared.baudRate, options.baudRate) } : declared;
        const opened = await options.openLink(transport, onLost, signal);
        localLink = opened;
        if (myEpoch !== epoch || signal.aborted || getPhase() === "error") {
          await closeLinkTargetOnce(opened);
          return;
        }
        openedLink = opened;
        step = "plugin";
        const connectedSession = await connectDeviceSession(options.device, opened.link, {
          signal,
          appVersion: APP_VERSION,
          has: hasPluginFeature,
          settings: resolvedPluginSettings,
          setSettings: (values) => enqueueUpdate(myEpoch, "settings", values),
          setPanel: (schema) => enqueueUpdate(myEpoch, "panel", schema),
          setProgress(fraction, text2) {
            if (myEpoch !== epoch || signal.aborted || !readingInFlight || callingCheck) return;
            const value = validatePluginProgress(fraction, text2);
            const time = performance.now();
            if (!value || time - lastProgress < PROGRESS_INTERVAL_MS) return;
            lastProgress = time;
            latestProgress = value;
            if (phase === "continuous" && !hasProgress) {
              progressTimer ??= setTimeout(() => {
                progressTimer = void 0;
                if (myEpoch !== epoch || signal.aborted || !readingInFlight || !latestProgress) return;
                hasProgress = true;
                options.onProgress?.(latestProgress);
              }, Math.max(0, CONTINUOUS_PROGRESS_DELAY_MS - (time - readStartedAt)));
              return;
            }
            hasProgress = true;
            options.onProgress?.(value);
          },
          setPartialReading(reading, endX) {
            if (myEpoch !== epoch || signal.aborted || !measuring || callingCheck || !options.onPartialReading) return;
            const shownAt = performance.now();
            if (shownAt < nextPartialAt) return;
            const checked = validateDeviceReading(reading);
            if (!checked.ok) {
              if (!warnedPartial) options.onLog?.(`Ignored partial reading: ${checked.reason}`);
              warnedPartial = true;
              return;
            }
            nextPartialAt = Infinity;
            setTimeout(() => {
              const now = performance.now();
              nextPartialAt = shownAt + Math.max(PARTIAL_INTERVAL_MS, 2 * (now - shownAt));
            }, 0);
            options.onPartialReading(checked.reading, typeof endX === "number" && Number.isFinite(endX) ? endX : void 0);
          },
          log: (message) => {
            if (myEpoch === epoch && !signal.aborted) {
              options.onLog?.(message);
            }
          },
          onFailure,
          setReadouts: (values) => applyReadouts(myEpoch, values)
        });
        if (myEpoch !== epoch) {
          await closeTargetOnce(connectedSession, opened);
          return;
        }
        if (signal.aborted || getPhase() === "error") {
          session = connectedSession;
          await closeTargetOnce(connectedSession, opened);
          return;
        }
        localSession = connectedSession;
        session = connectedSession;
        step = "identify";
        const nextIdentity = await localSession.identify();
        if (myEpoch !== epoch) {
          await closeTargetOnce(localSession, opened);
          return;
        }
        if (signal.aborted || getPhase() === "error") {
          await closeTargetOnce(localSession, opened);
          return;
        }
        const checkedIdentity = validateDeviceIdentity(nextIdentity);
        if (!checkedIdentity) {
          throw new Error("Device identity needs a model of 1 to 120 characters; firmware and serial number are optional text up to 120.");
        }
        step = "plugin";
        identity = checkedIdentity;
        const declaredPanel = localSession.panel ?? options.device.panel;
        if (declaredPanel !== void 0) {
          const checkedPanel = validateFormSchema(declaredPanel);
          if (!checkedPanel.ok) throw new Error(checkedPanel.reason);
          panel = checkedPanel.schema;
        }
        currentSettings = defaultFormValues(panel ?? {});
        requestedSettings = startingFormValues(panel ?? {}, {
          settingsSchema: options.pluginSettingsSchema,
          settings: resolvedPluginSettings,
          remembered: rememberedSettings
        });
        options.onSettings?.(requestedSettings);
        panelKnown = true;
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch !== epoch || signal.aborted || getPhase() === "error") return;
        const actionFields = Object.entries(panel ?? {}).filter(([, field]) => field.kind === "action");
        if (actionFields.length > 0 && typeof localSession.action !== "function") {
          options.onLog?.("This device has action buttons but no action handler; they stay disabled.");
        }
        pruneReadouts();
        emitStatus(readyStatus());
      } catch (error) {
        if (myEpoch !== epoch) {
          await closeTargetOnce(localSession, localLink);
          return;
        }
        if (signal.aborted || getPhase() === "error") {
          await closeTargetOnce(localSession ?? session, localLink ?? openedLink);
          return;
        }
        await transitionToError(myEpoch, errorMessage(error), step);
      }
    },
    async readOnce(settings) {
      if (phase !== "ready" || readingInFlight || !session || !controller) return;
      const myEpoch = epoch;
      const signal = controller.signal;
      let reading;
      if (settings) recordUserEdit(settings);
      await gateSettings(settings ?? currentSettings, () => {
        if (readingInFlight || getPhase() !== "ready") return;
        readingInFlight = true;
        pauseRequested = false;
        emitStatus(connectedStatus("reading"));
        reading = executeRead(currentSettings, myEpoch, signal);
      });
      if (!reading) return;
      try {
        await reading;
      } finally {
        if (myEpoch === epoch) readingInFlight = false;
      }
      if (myEpoch === epoch && !signal.aborted && getPhase() === "reading") {
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch === epoch && !signal.aborted && getPhase() === "reading") emitStatus(readyStatus());
      }
    },
    start(settings) {
      if (phase !== "ready" || readingInFlight || !session || !controller) return;
      const myEpoch = epoch;
      const signal = controller.signal;
      if (settings) recordUserEdit(settings);
      void gateSettings(settings ?? currentSettings, () => {
        if (readingInFlight || getPhase() !== "ready") return;
        pauseRequested = false;
        const myRunSeq = ++runSeq;
        emitStatus(connectedStatus("continuous"));
        void runContinuous(myEpoch, myRunSeq, signal);
      });
    },
    pause() {
      if (phase !== "continuous" && phase !== "reading" || pauseRequested) {
        return;
      }
      pauseRequested = true;
      if (!readingInFlight && intervalTimer !== null) {
        runSeq += 1;
        clearIntervalWait();
        emitStatus(readyStatus());
      } else if (measuring) {
        emitStatus(connectedStatus(phase));
        readStop?.abort();
      }
    },
    updateSettings(settings) {
      if (phase === "ready" || phase === "reading" || phase === "continuous" || phase === "action") {
        recordUserEdit(settings);
        void gateSettings(settings);
      }
    },
    validateSettings(settings) {
      if (!session || !controller) return {};
      const validation = validateFormValues(panel ?? {}, settings);
      if (!validation.ok) return validation.errors;
      const toError = (error) => ({ _form: errorMessage(error) });
      try {
        const errors = checkValues(validation.values, controller.signal);
        return errors instanceof Promise ? errors.catch(toError) : errors;
      } catch (error) {
        return toError(error);
      }
    },
    async action(id, settings) {
      if (phase !== "ready" || readingInFlight || !session?.action || !controller) {
        return;
      }
      const field = panel !== void 0 && Object.hasOwn(panel, id) ? panel[id] : void 0;
      if (field?.kind !== "action") {
        options.onLog?.(`Ignored unknown action "${id.slice(0, 64)}".`);
        return;
      }
      const myEpoch = epoch;
      const signal = controller.signal;
      let running;
      if (settings) recordUserEdit(settings);
      await gateSettings(settings ?? requestedSettings, () => {
        if (readingInFlight || getPhase() !== "ready") return;
        readingInFlight = true;
        emitStatus({ ...connectedStatus("action"), action: id });
        running = executeAction(id, field.title, currentSettings, myEpoch, signal);
      });
      if (!running) return;
      try {
        await running;
      } finally {
        if (myEpoch === epoch) readingInFlight = false;
      }
      if (myEpoch === epoch && !signal.aborted && getPhase() === "action") {
        const pendingUpdates = flushUpdates();
        if (pendingUpdates) await pendingUpdates;
        if (myEpoch === epoch && !signal.aborted && getPhase() === "action") emitStatus(readyStatus());
      }
    },
    async disconnect() {
      clearProgress();
      epoch += 1;
      const disconnectEpoch = epoch;
      runSeq += 1;
      clearIntervalWait();
      cancelCheck();
      controller?.abort();
      controller = null;
      readingInFlight = false;
      pauseRequested = false;
      identity = void 0;
      panel = void 0;
      panelKnown = false;
      updates = [];
      applyingUpdates = void 0;
      currentSettings = {};
      requestedSettings = {};
      clearReadouts();
      const closingSession = session;
      const closingLink = openedLink;
      if (phase !== "idle") {
        emitStatus({ phase: "idle" });
      }
      await closeTargetOnce(closingSession, closingLink);
      if (disconnectEpoch === epoch) {
        session = null;
        openedLink = null;
      }
    }
  };
}
const MAX_EXPORT_BASE_NAME = 120;
const CONTROL_AND_BIDI = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const FORBIDDEN_FILENAME_CHARS = /[\\/:*?"<>|]+/g;
const RESERVED_WINDOWS_NAME = /^(?:CON|PRN|AUX|NUL|COM[0-9\u00B9\u00B2\u00B3]|LPT[0-9\u00B9\u00B2\u00B3])(?:\.|$)/i;
function normalizeExtension(declaredExtension) {
  const trimmed = declaredExtension.trim().toLowerCase();
  if (!trimmed) return ".txt";
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}
function sanitizeBaseName(raw, ext) {
  let text2 = raw.replace(CONTROL_AND_BIDI, "").trim();
  if (ext.length > 1 && text2.toLowerCase().endsWith(ext)) {
    text2 = text2.slice(0, text2.length - ext.length);
  }
  text2 = text2.replace(FORBIDDEN_FILENAME_CHARS, "-").replace(/\s+/g, " ").replace(/^[.\s-]+|[.\s-]+$/g, "");
  if (!text2) return "";
  text2 = Array.from(text2).slice(0, MAX_EXPORT_BASE_NAME).join("").replace(/[.\s-]+$/g, "");
  if (!text2 || RESERVED_WINDOWS_NAME.test(text2)) return "";
  return text2;
}
function cleanPluginExportFileName(rawName, fallbackPaneName, declaredExtension) {
  const ext = normalizeExtension(declaredExtension);
  const base = sanitizeBaseName(rawName ?? "", ext) || sanitizeBaseName(fallbackPaneName, ext) || "export";
  return `${base}${ext}`;
}
function makeSerialLink(port, info) {
  const MAX_BYTES = 16 * 1024 * 1024;
  const MAX_TIMEOUT_MS = 6e5;
  const MAX_CLEAR_MS = 2e3;
  const PULL_MS = 6e4;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = new Uint8Array(4096);
  let start = 0;
  let end = 0;
  let pulling = false;
  let failure;
  let reading = false;
  let wake;
  function append(bytes) {
    if (buffer.length - end < bytes.length) {
      const held = end - start;
      let size = buffer.length;
      while (size < held + bytes.length) size *= 2;
      const next = size === buffer.length ? buffer : new Uint8Array(size);
      next.set(buffer.subarray(start, end));
      buffer = next;
      start = 0;
      end = held;
    }
    buffer.set(bytes, end);
    end += bytes.length;
  }
  function pull() {
    if (pulling || failure) return;
    pulling = true;
    port.receive(PULL_MS).then((bytes) => {
      pulling = false;
      append(bytes);
      wake?.();
    }, (error) => {
      pulling = false;
      failure = { error };
      wake?.();
    });
  }
  function change(ms, signal) {
    return new Promise((resolve2) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        wake = void 0;
        resolve2();
      };
      const timer = setTimeout(done, ms);
      wake = done;
      signal?.addEventListener("abort", done, { once: true });
    });
  }
  function claim() {
    if (reading) throw new Error("Another serial read is still waiting. Read one thing at a time.");
    reading = true;
  }
  async function take(find, { timeoutMs = 3e4, signal } = {}) {
    if (typeof timeoutMs !== "number" || !(timeoutMs >= 1 && timeoutMs <= MAX_TIMEOUT_MS)) {
      throw new Error("A serial read timeout must be from 1 to 600000 ms.");
    }
    claim();
    const deadline = performance.now() + timeoutMs;
    try {
      for (; ; ) {
        const found = find();
        if (found !== void 0) return found;
        if (failure) {
          const { error } = failure;
          failure = void 0;
          throw error;
        }
        if (end - start >= MAX_BYTES) throw new Error("The device sent 16 MiB without the expected end.");
        if (signal?.aborted) throw new Error("Serial read stopped.");
        const left = deadline - performance.now();
        if (left <= 0) throw new Error(`The device did not answer within ${timeoutMs} ms.`);
        pull();
        await change(left, signal);
      }
    } finally {
      reading = false;
    }
  }
  function readUntil(text2, options) {
    const pattern = encoder.encode(text2);
    const first = pattern[0];
    if (first === void 0) return Promise.reject(new Error("Serial text to wait for must not be empty."));
    let checked = 0;
    return take(() => {
      const bytes = buffer.subarray(start, end);
      for (let at = bytes.indexOf(first, checked); at >= 0 && at + pattern.length <= bytes.length; at = bytes.indexOf(first, at + 1)) {
        if (!pattern.every((byte, i) => bytes[at + i] === byte)) continue;
        start += at + pattern.length;
        return decoder.decode(bytes.subarray(0, at));
      }
      checked = Math.max(0, bytes.length - pattern.length + 1);
      return void 0;
    }, options);
  }
  return {
    info,
    async write(data) {
      const bytes = typeof data === "string" ? encoder.encode(data) : data;
      if (!(bytes instanceof Uint8Array)) throw new Error("Serial data must be text or a Uint8Array.");
      if (bytes.length > 0) await port.send(bytes);
    },
    readUntil,
    async readLine(options) {
      const line = await readUntil("\n", options);
      return line.endsWith("\r") ? line.slice(0, -1) : line;
    },
    async readBytes(length, options) {
      if (!Number.isInteger(length) || length < 1 || length > MAX_BYTES) {
        throw new Error("A serial block must have 1 to 16777216 bytes.");
      }
      return take(() => {
        if (end - start < length) return void 0;
        const bytes = buffer.slice(start, start + length);
        start += length;
        return bytes;
      }, options);
    },
    async clear({ quietMs = 50 } = {}) {
      if (typeof quietMs !== "number" || !(quietMs >= 1 && quietMs <= MAX_CLEAR_MS)) {
        throw new Error("quietMs must be from 1 to 2000 ms.");
      }
      claim();
      const deadline = performance.now() + MAX_CLEAR_MS;
      let failures = 0;
      try {
        for (; ; ) {
          start = 0;
          end = 0;
          if (failure) {
            failures += 1;
            const { error } = failure;
            failure = void 0;
            if (failures > 1) throw error;
          }
          pull();
          await change(quietMs);
          if (!failure && (end === 0 || performance.now() >= deadline)) {
            start = 0;
            end = 0;
            return;
          }
        }
      } finally {
        reading = false;
      }
    }
  };
}
const MiB = 1024 * 1024;
const MAX_QUEUED_BYTES = 64 * MiB;
function utf8ByteLength(text2) {
  let bytes = 0;
  for (let i = 0; i < text2.length; i++) {
    const code = text2.charCodeAt(i);
    if (code < 128) bytes += 1;
    else if (code < 2048) bytes += 2;
    else if (code >= 55296 && code <= 56319 && i + 1 < text2.length) {
      const next = text2.charCodeAt(i + 1);
      if (next >= 56320 && next <= 57343) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
const MAX_INSTALLED_SOURCE_BYTES = 1024 * 1024;
function pluginSourceSize(source) {
  return new TextEncoder().encode(source).byteLength;
}
function pluginSourceError(source, maxBytes) {
  if (source.length > maxBytes || pluginSourceSize(source) > maxBytes) {
    return `Plugin file must be at most ${maxBytes / (1024 * 1024)} MiB.`;
  }
}
const MAX_ERROR_LENGTH = 300;
const MAX_LOG_LENGTH = 500;
const MAX_LINK_TIMEOUT_MS = 6e5;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const STARTUP_TIMEOUT_MS = 5e3;
const PLUGIN_CALL_TIMEOUTS = { detect: 2e3, parse: 6e4, compute: 1e4, export: 6e4 };
function makeWireCopy(maxBytes, inspect = makeTypedArrayInspector(), maxNodes = 7e5) {
  const { create, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, keys, prototype, setPrototypeOf } = Object;
  const { apply } = Reflect;
  const WasFloat32Array = Float32Array;
  const WasFloat64Array = Float64Array;
  const WasUint8Array = Uint8Array;
  const typedSet = Uint8Array.prototype.set;
  const getBuffer = getOwnPropertyDescriptor(getPrototypeOf(Uint8Array.prototype), "buffer")?.get;
  const { isArray, prototype: arrayPrototype } = Array;
  const isView = ArrayBuffer.isView;
  const { isFinite } = Number;
  const WireError = Error;
  return function copy(value, json = false, transfer) {
    let budget = maxBytes;
    let nodes = maxNodes;
    function visit(input, depth) {
      if (depth > 40 || (budget -= 8) < 0) throw new WireError("Plugin message is too large.");
      if (!json && typeof input === "object" && input !== null) {
        const view = inspect(input);
        if (view) {
          if ((budget -= view.bytes) < 0) throw new WireError("Plugin message is too large.");
          const output = view.tag === "Float64Array" ? new WasFloat64Array(view.length) : view.tag === "Float32Array" ? new WasFloat32Array(view.length) : new WasUint8Array(view.length);
          apply(typedSet, output, [input]);
          if (transfer && getBuffer) transfer(apply(getBuffer, output, []));
          return output;
        }
      }
      if (--nodes < 0) throw new WireError("Plugin message is too large.");
      if (input === void 0 && !json) return void 0;
      if (input === null || typeof input === "boolean") return input;
      if (typeof input === "number" && isFinite(input)) return input;
      if (typeof input === "string") {
        budget -= input.length * 2;
        if (budget >= 0) return input;
        throw new WireError("Plugin message is too large.");
      }
      if (typeof input !== "object" || input === null) throw new WireError("Invalid plugin message value.");
      if (isView(input)) throw new WireError("Invalid plugin message typed array.");
      const array = isArray(input);
      const proto = getPrototypeOf(input);
      if (!array && proto !== null && proto !== prototype) throw new WireError("Invalid plugin message object.");
      const length = array ? getOwnPropertyDescriptor(input, "length")?.value : void 0;
      if (array && (typeof length !== "number" || length > nodes || length * 8 > budget)) {
        throw new WireError("Invalid plugin message size.");
      }
      const entries = keys(input);
      if (entries.length > nodes || array && length !== entries.length) {
        throw new WireError("Invalid plugin message size.");
      }
      const result = array ? setPrototypeOf([], null) : create(null);
      for (let i = 0; i < entries.length; i += 1) {
        const key = entries[i];
        if (key === void 0 || array && key !== `${i}` || !json && (key === "__proto__" || key === "constructor" || key === "prototype")) {
          throw new WireError("Invalid plugin message key.");
        }
        budget -= key.length * 2;
        const descriptor = getOwnPropertyDescriptor(input, key);
        if (!descriptor || !hasOwn(descriptor, "value")) throw new WireError("Invalid plugin message field.");
        result[key] = visit(descriptor.value, depth + 1);
      }
      return array ? setPrototypeOf(result, arrayPrototype) : result;
    }
    return visit(value, 0);
  };
}
const MAX_WAITING_MESSAGES = 100;
const DEVICE_SETUP_TIMEOUT_MS = 3e4;
const RECEIVE_TIMEOUT_MS = 3e4;
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const TEXT_ENCODER = new TextEncoder();
function readSourceFile(file) {
  const bytes = readFileSync(file);
  const source = TEXT_DECODER.decode(bytes);
  const fileName = file instanceof URL ? file.pathname : String(file);
  return { source, fileName };
}
function createVmRealm(register) {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    URL,
    URLSearchParams,
    performance,
    structuredClone
  };
  const context = vm.createContext(sandbox);
  Object.defineProperty(context, "definePlugin", { value: register, configurable: false, writable: false });
  const captured = vm.runInContext(
    "({ objectProto: Object.prototype, uint8Array: Uint8Array, float32Array: Float32Array, float64Array: Float64Array, arrayBuffer: ArrayBuffer, isView: ArrayBuffer.isView })",
    context
  );
  vm.runInContext(`{
    const HostTextEncoder = TextEncoder;
    globalThis.TextEncoder = class TextEncoder extends HostTextEncoder {
      encode(text) { return new Uint8Array(super.encode(text)); }
    };
  }`, context);
  return { context, ...captured };
}
function isVmPlainObject(value, realm) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === realm.objectProto || proto === Object.prototype || proto === null;
}
function readOwnField(target, key) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor) return void 0;
  if (!Object.hasOwn(descriptor, "value")) throw new Error("Plugin data cannot contain accessors.");
  return descriptor.value;
}
function fromVm(value, realm, depth = 0) {
  if (depth > 40) throw new Error("Plugin message is too large.");
  if (value === null || value === void 0 || typeof value !== "object") return value;
  if (realm.isView(value) || ArrayBuffer.isView(value)) {
    const view = value;
    const tag = Object.prototype.toString.call(view);
    const bufTag = Object.prototype.toString.call(view.buffer);
    if (bufTag !== "[object ArrayBuffer]") return view;
    if (tag === "[object Uint8Array]" && Object.getPrototypeOf(view) === realm.uint8Array.prototype) {
      return new Uint8Array(view);
    }
    if (tag === "[object Float32Array]" && Object.getPrototypeOf(view) === realm.float32Array.prototype) {
      return new Float32Array(view);
    }
    if (tag === "[object Float64Array]" && Object.getPrototypeOf(view) === realm.float64Array.prototype) {
      return new Float64Array(view);
    }
    return view;
  }
  if (Array.isArray(value)) {
    const length = readOwnField(value, "length");
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) return value;
    const out2 = new Array(length);
    for (let i = 0; i < length; i += 1) {
      if (Object.hasOwn(value, i)) out2[i] = fromVm(readOwnField(value, i), realm, depth + 1);
    }
    return out2;
  }
  if (!isVmPlainObject(value, realm)) return value;
  const keys = Object.keys(value);
  const hasReserved = keys.some((key) => key === "__proto__" || key === "constructor" || key === "prototype");
  const out = hasReserved ? /* @__PURE__ */ Object.create(null) : {};
  for (const key of keys) {
    out[key] = fromVm(readOwnField(value, key), realm, depth + 1);
  }
  return out;
}
function toVm(value, realm, depth = 0) {
  if (depth > 40) throw new Error("Plugin input is too deeply nested.");
  if (value === null || value === void 0 || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value)) {
    if (value instanceof Uint8Array) {
      const copy = new realm.uint8Array(value.length);
      copy.set(value);
      return copy;
    }
    if (value instanceof Float32Array) {
      const copy = new realm.float32Array(value.length);
      copy.set(value);
      return copy;
    }
    if (value instanceof Float64Array) {
      const copy = new realm.float64Array(value.length);
      copy.set(value);
      return copy;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toVm(item, realm, depth + 1));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = toVm(entry, realm, depth + 1);
  }
  return out;
}
function projectFields(raw, fields, realm) {
  const out = {};
  for (const key of fields) {
    const val = readOwnField(raw, key);
    if (val !== void 0) out[key] = fromVm(val, realm);
  }
  return out;
}
function evaluatePluginSource(source, fileName, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_INSTALLED_SOURCE_BYTES;
  const sizeError = pluginSourceError(source, maxBytes);
  if (sizeError) throw new Error(sizeError);
  const appVersion = options.appVersion ?? APP_VERSION;
  const { versionError: versionError2 } = makePluginVersionChecks(appVersion);
  let calls = 0;
  let sealed = false;
  let capturedRaw;
  let capturedError;
  const realm = createVmRealm((value) => {
    calls += 1;
    if (calls !== 1 || sealed) {
      capturedError = new Error("Plugin must call definePlugin exactly once, synchronously.");
      return;
    }
    capturedRaw = value;
  });
  const script = new vm.Script(source, { filename: fileName });
  script.runInContext(realm.context, { timeout: STARTUP_TIMEOUT_MS });
  sealed = true;
  if (capturedError !== void 0) {
    throw capturedError instanceof Error ? capturedError : new Error(String(capturedError));
  }
  if (calls !== 1) {
    throw new Error("Plugin must call definePlugin exactly once, synchronously.");
  }
  if (!isVmPlainObject(capturedRaw, realm)) {
    throw new Error("Plugin definition must be an object.");
  }
  const apiVersion = readOwnField(capturedRaw, "apiVersion");
  if (apiVersion !== 1) throw new Error("This plugin needs a newer Mergen Scope.");
  const minAppVersion = readOwnField(capturedRaw, "minAppVersion");
  const incompatible = versionError2(apiVersion, minAppVersion);
  if (incompatible) throw new Error(incompatible);
  if (Object.hasOwn(capturedRaw, "permissions")) throw new Error("Plugin permissions are not supported yet.");
  const contributesRaw = readOwnField(capturedRaw, "contributes");
  if (!isVmPlainObject(contributesRaw, realm)) throw new Error("Plugin contributions must be an object.");
  const functions = {};
  const projectedContributes = {};
  for (const key of Object.keys(contributesRaw)) {
    if (key !== "devices" && key !== "parsers" && key !== "analyses" && key !== "exporters" && key !== "presets" && key !== "modes") {
      throw new Error(`Unsupported plugin contribution "${key.slice(0, 120)}".`);
    }
    const entries = readOwnField(contributesRaw, key);
    if (entries === void 0) continue;
    const limit = PLUGIN_CONTRIBUTION_LIMITS[key];
    const length = Array.isArray(entries) ? readOwnField(entries, "length") : void 0;
    if (!Array.isArray(entries) || typeof length !== "number" || length > limit) {
      throw new Error(`A plugin may contribute at most ${limit} ${key} in an array.`);
    }
    const table = {};
    functions[key] = table;
    const list2 = [];
    for (let i = 0; i < length; i += 1) {
      const entry = readOwnField(entries, i);
      if (key === "presets" || key === "modes") {
        list2.push(fromVm(entry, realm));
        continue;
      }
      if (!isVmPlainObject(entry, realm)) {
        list2.push(fromVm(entry, realm));
        continue;
      }
      const id = readOwnField(entry, "id");
      if (typeof id !== "string") {
        list2.push({ id: fromVm(id, realm) });
        continue;
      }
      const label = key === "devices" ? "Device" : key === "parsers" ? "Parser" : key === "analyses" ? "Analysis" : "Exporter";
      let method;
      let data;
      let detect;
      try {
        switch (key) {
          case "devices":
            method = "connect";
            data = projectFields(entry, ["id", "name", "note", "transport", "panel", "readTimeoutMs"], realm);
            break;
          case "parsers":
            method = "parse";
            data = projectFields(entry, ["id", "name", "extensions"], realm);
            detect = readOwnField(entry, "detect");
            if (detect !== void 0 && typeof detect !== "function") throw new Error("Detect must be a function.");
            if (detect !== void 0) data.detect = true;
            break;
          case "analyses":
            method = "compute";
            data = projectFields(entry, ["id", "title", "description", "accepts", "secondTrace", "params"], realm);
            break;
          case "exporters":
            method = "export";
            data = projectFields(entry, ["id", "title", "fileExtension", "options"], realm);
            break;
        }
        const run = readOwnField(entry, method);
        if (typeof run !== "function") throw new Error(`Plugin must provide ${method}().`);
        table[id] = {
          target: entry,
          run,
          ...typeof detect === "function" ? { detect } : {}
        };
      } catch (error) {
        throw new Error(`${label} "${id.slice(0, 64)}": ${pluginValidationError(error, "Invalid contribution.")}`);
      }
      list2.push(data);
    }
    projectedContributes[key] = list2;
  }
  const rawSettings = readOwnField(capturedRaw, "settings");
  const projected = {
    ...projectFields(capturedRaw, ["id", "name", "version", "author", "description"], realm),
    apiVersion,
    ...minAppVersion !== void 0 ? { minAppVersion: fromVm(minAppVersion, realm) } : {},
    ...rawSettings !== void 0 ? { settings: fromVm(rawSettings, realm) } : {},
    contributes: projectedContributes
  };
  const manifestInput = options.appVersion !== void 0 && options.appVersion !== APP_VERSION ? { ...projected, minAppVersion: void 0 } : projected;
  const checked = validatePluginManifest(manifestInput);
  if (!checked.ok) throw new Error(checked.reason);
  const manifest = typeof minAppVersion === "string" && checked.manifest.minAppVersion === void 0 ? { ...checked.manifest, minAppVersion } : checked.manifest;
  return { manifest, realm, functions };
}
function loadPlugin(file, options) {
  const { source, fileName } = readSourceFile(file);
  return evaluatePluginSource(source, fileName, options).manifest;
}
function loadPluginSource(source, fileName = "plugin.js", options) {
  return evaluatePluginSource(source, fileName, options).manifest;
}
function deepEqual(actual, expected) {
  if (Object.is(actual, expected)) return true;
  if (actual instanceof Uint8Array && expected instanceof Uint8Array) {
    if (actual.byteLength !== expected.byteLength) return false;
    for (let i = 0; i < actual.byteLength; i += 1) {
      if (actual[i] !== expected[i]) return false;
    }
    return true;
  }
  if (typeof actual !== "object" || actual === null || typeof expected !== "object" || expected === null) return false;
  if (Array.isArray(actual) !== Array.isArray(expected)) return false;
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    return actual.every((item, index) => deepEqual(item, expected[index]));
  }
  const actualKeys = Object.keys(actual);
  const expectedKeys = Object.keys(expected);
  if (actualKeys.length !== expectedKeys.length) return false;
  return actualKeys.every((key) => Object.hasOwn(expected, key) && deepEqual(actual[key], expected[key]));
}
const copyJsonMessage = makeWireCopy(MAX_MESSAGE_BYTES);
function cloneLinkValue(value, binary, direction) {
  if (ArrayBuffer.isView(value)) {
    const view = inspectPluginTypedArray(value);
    if (view?.tag !== "Uint8Array") throw new Error("WebSocket binary messages must be a Uint8Array.");
    if (!binary) {
      throw new Error(direction === "send" ? "Binary WebSocket messages require binary: true in the transport." : "The WebSocket sent a binary message. Only JSON text is supported.");
    }
    if (view.bytes > MAX_MESSAGE_BYTES) throw new Error("A WebSocket message exceeded 16 MiB.");
    return { value: new Uint8Array(value), bytes: view.bytes };
  }
  let encoded;
  if (direction === "send") copyJsonMessage(value, true);
  try {
    encoded = JSON.stringify(value);
  } catch {
    encoded = void 0;
  }
  if (encoded === void 0) throw new Error("A WebSocket message could not be encoded as JSON.");
  const bytes = encoded.length > MAX_MESSAGE_BYTES ? MAX_MESSAGE_BYTES + 1 : utf8ByteLength(encoded);
  if (bytes > MAX_MESSAGE_BYTES) throw new Error("A WebSocket message exceeded 16 MiB.");
  return { value: JSON.parse(encoded), bytes };
}
function createFakeSerial(answer = () => void 0, info = {}) {
  const written = [];
  let unread = [];
  let closed;
  let lost;
  let waiting;
  function push(data) {
    unread.push(typeof data === "string" ? TEXT_ENCODER.encode(data) : Uint8Array.from(data));
    waiting?.();
  }
  function end(reason, report) {
    if (closed) return;
    closed = new Error(reason);
    waiting?.();
    if (report) lost?.(reason);
  }
  return {
    written,
    get closed() {
      return closed !== void 0;
    },
    push,
    lose(reason = "The USB device was disconnected.") {
      end(reason, true);
    },
    _attach(onLost) {
      lost = onLost;
      const link = makeSerialLink({
        async send(bytes) {
          if (closed) throw closed;
          const text2 = new TextDecoder().decode(bytes);
          written.push(text2);
          const reply = answer(text2, bytes);
          if (reply !== void 0) push(reply);
        },
        async receive(timeoutMs) {
          if (!closed && unread.length === 0) {
            await new Promise((resolve2) => {
              const timer = setTimeout(resolve2, timeoutMs);
              waiting = () => {
                clearTimeout(timer);
                resolve2();
              };
            });
            waiting = void 0;
          }
          if (closed) throw closed;
          const bytes = Buffer.concat(unread);
          unread = [];
          return Uint8Array.from(bytes);
        }
      }, info);
      return { link, close: async () => end("The serial port was closed.", false) };
    }
  };
}
function createFakeLink(steps = [], options = {}) {
  const queue = [...steps];
  const sent = [];
  const waiting = [];
  let queuedBytes = 0;
  const receivers = [];
  const timers = /* @__PURE__ */ new Set();
  let binary = false;
  let closed = false;
  let closedError;
  let onLostCallback;
  function schedule(delayMs, fn) {
    if (!delayMs || delayMs <= 0) {
      fn();
      return;
    }
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, delayMs);
    timers.add(id);
  }
  function terminate(reason, reportLoss) {
    if (closed) return;
    closed = true;
    closedError = new Error(reason);
    for (const id of timers) clearTimeout(id);
    timers.clear();
    waiting.length = 0;
    queuedBytes = 0;
    for (const waiter of receivers.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(closedError);
    }
    if (reportLoss) onLostCallback?.(reason);
  }
  function deliver(raw) {
    if (closed) return;
    let payload;
    try {
      payload = cloneLinkValue(raw, binary, "receive");
    } catch (error) {
      terminate(error instanceof Error ? error.message : String(error), true);
      return;
    }
    if (receivers.length === 0) {
      if (waiting.length >= MAX_WAITING_MESSAGES) {
        terminate("More than 100 WebSocket messages were waiting.", true);
        return;
      }
      if (queuedBytes + payload.bytes > MAX_QUEUED_BYTES) {
        terminate("More than 64 MiB of WebSocket messages were waiting. The plugin is not reading replies.", true);
        return;
      }
    }
    const waiter = receivers.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(payload.value);
    } else {
      waiting.push({ data: payload.value, bytes: payload.bytes });
      queuedBytes += payload.bytes;
    }
  }
  function drainLeadingPushes() {
    while (queue.length > 0 && !closed) {
      const next = queue[0];
      if (!next || Object.hasOwn(next, "expect") || Object.hasOwn(next, "reply") || Object.hasOwn(next, "replies")) break;
      if (Object.hasOwn(next, "push")) {
        queue.shift();
        schedule(next.delayMs, () => deliver(next.push));
      } else if (next.disconnect !== void 0) {
        queue.shift();
        const reason = typeof next.disconnect === "string" ? next.disconnect : "The connection was lost.";
        schedule(next.delayMs, () => terminate(reason, true));
      } else {
        break;
      }
    }
  }
  const fake = {
    sent,
    get closed() {
      return closed;
    },
    push(message) {
      deliver(message);
    },
    lose(reason = "The connection was lost.") {
      terminate(reason, true);
    },
    assertDone() {
      if (queue.length > 0) {
        throw new Error(`Fake link has ${queue.length} unconsumed scripted step(s).`);
      }
    },
    async _attach(isBinary, onLost, signal) {
      binary = isBinary;
      onLostCallback = onLost;
      if (signal.aborted) throw new Error("Connection cancelled.");
      if (options.connectDelayMs && options.connectDelayMs > 0) {
        await new Promise((resolveDelay, rejectDelay) => {
          const onAbort = () => {
            clearTimeout(timer);
            rejectDelay(new Error("Connection cancelled."));
          };
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolveDelay();
          }, options.connectDelayMs);
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
      if (options.failConnect) throw new Error(options.failConnect);
      const link = {
        async send(message) {
          if (closed) throw closedError ?? new Error("The WebSocket was closed.");
          const payload = cloneLinkValue(message, binary, "send");
          sent.push(payload.value);
          if (options.onSend) {
            const dynamic = await options.onSend(payload.value);
            if (dynamic !== void 0) deliver(dynamic);
            return;
          }
          if (queue.length > 0) {
            const step = queue.shift();
            if (!step) return;
            if (Object.hasOwn(step, "expect")) {
              const expected = step.expect;
              if (typeof expected === "function") {
                const ok = expected(payload.value);
                if (ok === false) {
                  throw new Error(`Unexpected message sent to fake link: ${JSON.stringify(payload.value)}`);
                }
              } else if (!deepEqual(payload.value, expected)) {
                throw new Error(`Fake link expected ${JSON.stringify(expected)} but received ${JSON.stringify(payload.value)}.`);
              }
            }
            const runReply = () => {
              if (closed) return;
              if (step.disconnect !== void 0) {
                const reason = typeof step.disconnect === "string" ? step.disconnect : "The connection was lost.";
                terminate(reason, true);
                return;
              }
              if (step.replies !== void 0) {
                for (const item of step.replies) deliver(item);
              } else if (Object.hasOwn(step, "reply")) {
                const value = typeof step.reply === "function" ? step.reply(payload.value) : step.reply;
                deliver(value);
              }
              drainLeadingPushes();
            };
            schedule(step.delayMs, runReply);
          }
        },
        async receive(receiveOptions) {
          if (closed) throw closedError ?? new Error("The WebSocket was closed.");
          const timeoutMs = receiveOptions?.timeoutMs ?? RECEIVE_TIMEOUT_MS;
          if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_LINK_TIMEOUT_MS) {
            throw new Error("Invalid plugin receive timeout.");
          }
          const next = waiting.shift();
          if (next) {
            queuedBytes -= next.bytes;
            return next.data;
          }
          return new Promise((resolveMessage, rejectMessage) => {
            const waiter = {
              resolve: resolveMessage,
              reject: rejectMessage,
              timer: setTimeout(() => {
                const index = receivers.indexOf(waiter);
                if (index >= 0) receivers.splice(index, 1);
                rejectMessage(new Error("Timed out waiting for a WebSocket message."));
              }, timeoutMs)
            };
            receivers.push(waiter);
          });
        }
      };
      drainLeadingPushes();
      return {
        link,
        async close() {
          terminate("The WebSocket was closed.", false);
        }
      };
    }
  };
  return fake;
}
function pickContribution(list2, pluginId, requestedId, kind) {
  if (!list2 || list2.length === 0) throw new Error(`Plugin "${pluginId}" does not declare any ${kind}.`);
  if (requestedId === void 0) {
    if (list2.length === 1 && list2[0]) return list2[0];
    throw new Error(`Plugin "${pluginId}" declares multiple ${kind}; pass the ID (${list2.map((item) => item.id).join(", ")}).`);
  }
  const local = requestedId.startsWith(`${pluginId}/`) ? requestedId.slice(pluginId.length + 1) : requestedId;
  const found = list2.find((item) => item.id === local);
  if (!found) throw new Error(`Plugin "${pluginId}" does not declare ${kind} "${requestedId}".`);
  return found;
}
function withTimeout(promise, ms, message, signal) {
  promise.catch(() => {
  });
  return new Promise((resolveResult, rejectResult) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectResult(new Error("Plugin operation cancelled."));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectResult(new Error(message));
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    promise.then((value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveResult(value);
    }, (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectResult(error);
    });
  });
}
function makeHas(features) {
  if (!features) return hasPluginFeature;
  const allowed = new Set(features);
  return (feature) => typeof feature === "string" && allowed.has(feature);
}
function resolvePluginSettings(schema, supplied) {
  const checked = validateFormValues(schema ?? {}, supplied);
  if (!checked.ok) throw new Error(Object.values(checked.errors).join(" "));
  return Object.freeze({ ...checked.values });
}
async function connectDevice(file, options = {}) {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.devices, evaluated.manifest.id, options.deviceId, "devices");
  const callable = evaluated.functions.devices?.[declaration.id];
  if (!callable) throw new Error(`Device "${declaration.id}" is missing its connect() handler.`);
  if (declaration.transport.kind === "websocket" && !options.link) {
    throw new Error(`Device "${declaration.id}" uses a WebSocket transport; pass { link: createFakeLink(...) }.`);
  }
  if (declaration.transport.kind === "serial" && !options.serial) {
    throw new Error(`Device "${declaration.id}" uses a serial transport; pass { serial: createFakeSerial(...) }.`);
  }
  if (declaration.transport.kind === "none" && (options.link || options.serial)) {
    throw new Error(`Device "${declaration.id}" has transport "none" and does not accept a link.`);
  }
  const appVersion = options.appVersion ?? APP_VERSION;
  const has = makeHas(options.features);
  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);
  const logs = [];
  const readings = [];
  const partialReadings = [];
  const statuses = [];
  const panels = [];
  const settingsHistory = [];
  const readoutHistory = [];
  const progress = [];
  let currentSettings = startingFormValues(declaration.panel ?? {}, {
    settingsSchema: evaluated.manifest.settings,
    settings: pluginSettings
  });
  let settingsSeq = 0;
  let currentReadouts = {};
  let lastSettingsErrors = {};
  let lastStatus = { phase: "idle" };
  let skipped;
  const deviceDefinition = {
    ...declaration,
    async connect(ctx) {
      const serial = ctx.link && "readUntil" in ctx.link ? ctx.link : void 0;
      const messages = ctx.link && "send" in ctx.link ? ctx.link : void 0;
      const vmLink = serial ? {
        ...serial,
        write: (data) => serial.write(typeof data === "string" ? data : fromVm(data, evaluated.realm)),
        readBytes: async (length, readOptions) => toVm(await serial.readBytes(length, readOptions), evaluated.realm)
      } : messages ? {
        async send(message) {
          await messages.send(fromVm(message, evaluated.realm));
        },
        async receive(receiveOpts) {
          const reply = await messages.receive(receiveOpts);
          return toVm(reply, evaluated.realm);
        }
      } : null;
      const vmCtx = {
        appVersion,
        has,
        signal: ctx.signal,
        settings: Object.freeze(toVm(ctx.settings, evaluated.realm)),
        link: vmLink,
        log(message) {
          if (typeof message === "string") ctx.log(message.slice(0, MAX_LOG_LENGTH));
        },
        setProgress(fraction, text2) {
          ctx.setProgress(fraction, text2);
        },
        onFailure(reason) {
          ctx.onFailure(typeof reason === "string" ? reason.slice(0, MAX_ERROR_LENGTH) : "The device plugin failed.");
        },
        setReadouts(values) {
          try {
            ctx.setReadouts(fromVm(values, evaluated.realm));
          } catch (error) {
            ctx.log(`Ignored readout update: ${pluginValidationError(error, "Invalid readouts.")}`);
          }
        },
        setSettings(values) {
          try {
            ctx.setSettings(fromVm(values, evaluated.realm));
          } catch (error) {
            ctx.log(`Ignored device settings update: ${pluginValidationError(error, "Invalid settings.")}`);
          }
        },
        setPanel(panel) {
          try {
            ctx.setPanel(fromVm(panel, evaluated.realm));
          } catch (error) {
            ctx.log(`Ignored device panel update: ${pluginValidationError(error, "Invalid panel.")}`);
          }
        },
        setPartialReading(reading, endX) {
          try {
            ctx.setPartialReading(fromVm(reading, evaluated.realm), endX);
          } catch (error) {
            ctx.log(`Ignored partial reading: ${pluginValidationError(error, "Invalid reading.")}`);
          }
        }
      };
      const rawSession = await withTimeout(
        Promise.resolve(callable.run.call(callable.target, vmCtx)),
        DEVICE_SETUP_TIMEOUT_MS,
        `Plugin connect timed out after ${DEVICE_SETUP_TIMEOUT_MS} ms.`,
        ctx.signal
      );
      if (!rawSession || typeof rawSession.identify !== "function" || typeof rawSession.read !== "function" || typeof rawSession.close !== "function" || rawSession.check !== void 0 && typeof rawSession.check !== "function" || rawSession.action !== void 0 && typeof rawSession.action !== "function") {
        throw new Error("Plugin returned an invalid device session.");
      }
      const rawPanel = readOwnField(rawSession, "panel");
      const sessionPanel = rawPanel === void 0 ? void 0 : fromVm(rawPanel, evaluated.realm);
      return {
        ...sessionPanel !== void 0 ? { panel: sessionPanel } : {},
        async identify() {
          const result = await withTimeout(
            Promise.resolve(rawSession.identify()),
            DEVICE_SETUP_TIMEOUT_MS,
            `Plugin identify timed out after ${DEVICE_SETUP_TIMEOUT_MS} ms.`,
            ctx.signal
          );
          return fromVm(result, evaluated.realm);
        },
        ...rawSession.check ? {
          async check(values) {
            const vmValues = toVm(values, evaluated.realm);
            const checked = await (rawSession.check?.(vmValues) ?? null);
            if (checked === null) return null;
            if (typeof checked !== "string") throw new Error("Plugin returned an invalid check result.");
            return checked.slice(0, MAX_ERROR_LENGTH);
          }
        } : {},
        async read(values, readOptions) {
          const vmValues = toVm(values, evaluated.realm);
          const result = await rawSession.read(vmValues, { signal: readOptions.signal });
          return fromVm(result, evaluated.realm);
        },
        ...rawSession.action ? {
          async action(id, values) {
            const vmValues = toVm(values, evaluated.realm);
            await rawSession.action?.(id, vmValues);
          }
        } : {},
        async close() {
          await rawSession.close();
        }
      };
    }
  };
  const runner = createDeviceRunner({
    device: deviceDefinition,
    pluginSettingsSchema: evaluated.manifest.settings,
    pluginSettings,
    openLink: async (transport, onLost, signal) => {
      if (transport.kind === "none") return { link: null, close: async () => {
      } };
      if (transport.kind === "websocket" && options.link) {
        return options.link._attach(transport.binary === true, onLost, signal);
      }
      if (transport.kind === "serial" && options.serial) return options.serial._attach(onLost);
      throw new Error("Unsupported device transport.");
    },
    onReading(reading) {
      readings.push(reading);
    },
    onNoReading(reason) {
      skipped = { kind: "skipped", ...reason !== null ? { reason } : {} };
    },
    onPartialReading(reading, endX) {
      partialReadings.push({ reading, ...endX !== void 0 ? { endX } : {} });
    },
    onStatus(status) {
      lastStatus = status;
      statuses.push(status);
      if (status.panel !== void 0 && panels.at(-1) !== status.panel) {
        panels.push(status.panel);
      }
    },
    onSettings(values) {
      currentSettings = { ...values };
      settingsSeq += 1;
      settingsHistory.push(currentSettings);
    },
    onSettingsErrors(errors) {
      lastSettingsErrors = errors;
    },
    onReadouts(values) {
      currentReadouts = { ...values };
      readoutHistory.push(currentReadouts);
    },
    onLog(message) {
      logs.push(message.slice(0, MAX_LOG_LENGTH));
    },
    onProgress(update) {
      progress.push(update);
    }
  });
  const currentStatus = () => lastStatus;
  await runner.connect();
  if (currentStatus().phase === "error") {
    throw new Error(currentStatus().error || "Device connection failed.");
  }
  const identity = currentStatus().identity;
  if (!identity) {
    throw new Error("Device did not complete identification.");
  }
  return {
    manifest: evaluated.manifest,
    device: declaration,
    identity,
    get panel() {
      return currentStatus().panel;
    },
    get settings() {
      return currentSettings;
    },
    get readouts() {
      return currentReadouts;
    },
    panels,
    settingsHistory,
    readoutHistory,
    progress,
    logs,
    readings,
    partialReadings,
    get status() {
      return currentStatus();
    },
    statuses,
    async check(partial) {
      const merged = partial ? { ...currentSettings, ...partial } : currentSettings;
      const errors = await runner.validateSettings(merged);
      const first = Object.values(errors)[0] ?? null;
      return { ok: first === null, errors, reason: first };
    },
    stop() {
      runner.pause();
    },
    async read(partial) {
      if (currentStatus().phase === "error") throw new Error(currentStatus().error || "Device is in an error state.");
      const merged = partial ? { ...currentSettings, ...partial } : currentSettings;
      const before = readings.length;
      skipped = void 0;
      const seqBefore = settingsSeq;
      lastSettingsErrors = {};
      await runner.readOnce(merged);
      if (currentStatus().phase === "error") throw new Error(currentStatus().error || "Device read failed.");
      if (skipped) {
        if (partial && settingsSeq === seqBefore) currentSettings = merged;
        return skipped;
      }
      if (readings.length === before) {
        const reason = currentStatus().error ?? Object.values(lastSettingsErrors)[0] ?? "Device read was refused.";
        throw new Error(reason);
      }
      if (partial && settingsSeq === seqBefore) currentSettings = merged;
      const latest = readings.at(-1);
      if (!latest) throw new Error("Device read did not return data.");
      return latest;
    },
    async action(id, partial) {
      if (currentStatus().phase === "error") throw new Error(currentStatus().error || "Device is in an error state.");
      const activePanel = currentStatus().panel ?? {};
      if (!Object.hasOwn(activePanel, id) || activePanel[id]?.kind !== "action") {
        throw new Error(`Unknown action "${id}".`);
      }
      if (!currentStatus().actionHandler) {
        throw new Error("This device does not handle actions.");
      }
      const merged = partial ? { ...currentSettings, ...partial } : currentSettings;
      const seqBefore = settingsSeq;
      lastSettingsErrors = {};
      await runner.action(id, merged);
      if (currentStatus().phase === "error") throw new Error(currentStatus().error || "Device action failed.");
      const refused = Object.values(lastSettingsErrors)[0] ?? currentStatus().error;
      if (refused) throw new Error(refused);
      if (partial && settingsSeq === seqBefore) currentSettings = merged;
    },
    updateSettings(partial) {
      currentSettings = { ...currentSettings, ...partial };
      runner.updateSettings(currentSettings);
    },
    async close() {
      await runner.disconnect();
    }
  };
}
function createOperationContext(signal, logs, progress, options, settings, realm) {
  const appVersion = options.appVersion ?? APP_VERSION;
  const has = makeHas(options.features);
  const vmSettings = Object.freeze(toVm(settings, realm));
  let lastProgress = -Infinity;
  let reported = false;
  let active = true;
  const ctx = {
    appVersion,
    has,
    signal,
    settings: vmSettings,
    log(message) {
      if (active && typeof message === "string") logs.push(message.slice(0, MAX_LOG_LENGTH));
    },
    setProgress(fraction, text2) {
      if (!active || signal.aborted) return;
      const checked = validatePluginProgress(fraction, text2);
      const now = performance.now();
      if (!checked || now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      reported = true;
      progress.push(checked);
    }
  };
  return {
    ctx,
    finish() {
      active = false;
      if (reported) progress.push(void 0);
    }
  };
}
function normalizeInputBytes(bytes) {
  if (typeof bytes === "string") return TEXT_ENCODER.encode(bytes);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}
async function runParser(file, input, options = {}) {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.parsers, evaluated.manifest.id, options.parserId, "parsers");
  const callable = evaluated.functions.parsers?.[declaration.id];
  if (!callable) throw new Error(`Parser "${declaration.id}" is missing its parse() handler.`);
  if (!declaration.extensions.some((ext) => input.fileName.toLowerCase().endsWith(ext.toLowerCase()))) {
    throw new Error("The file extension does not match the parser.");
  }
  const bytes = normalizeInputBytes(input.bytes);
  if (bytes.byteLength > MAX_PARSER_INPUT_BYTES) {
    throw new Error(`Parser input may contain at most ${MAX_PARSER_INPUT_BYTES} bytes.`);
  }
  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);
  const logs = [];
  const progress = [];
  if (!options.skipDetect && callable.detect) {
    const controller2 = new AbortController();
    const signal2 = options.signal ? AbortSignal.any([controller2.signal, options.signal]) : controller2.signal;
    const op2 = createOperationContext(signal2, logs, progress, options, pluginSettings, evaluated.realm);
    try {
      const head = bytes.subarray(0, MAX_PARSER_HEAD_BYTES);
      const vmInput = toVm({ fileName: input.fileName, head }, evaluated.realm);
      const rawDetect = await withTimeout(
        Promise.resolve().then(() => callable.detect?.call(callable.target, vmInput, op2.ctx)),
        PLUGIN_CALL_TIMEOUTS.detect,
        `Plugin detect timed out after ${PLUGIN_CALL_TIMEOUTS.detect} ms.`,
        signal2
      );
      const checked = validateDetectResult(fromVm(rawDetect, evaluated.realm));
      if (!checked.ok) throw new Error(checked.reason);
      if (!checked.value) return { detected: false, logs, progress };
    } finally {
      controller2.abort();
      op2.finish();
    }
  }
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const op = createOperationContext(signal, logs, progress, options, pluginSettings, evaluated.realm);
  try {
    const vmInput = toVm({ fileName: input.fileName, bytes }, evaluated.realm);
    const rawData = await withTimeout(
      Promise.resolve().then(() => callable.run.call(callable.target, vmInput, op.ctx)),
      PLUGIN_CALL_TIMEOUTS.parse,
      `Plugin parse timed out after ${PLUGIN_CALL_TIMEOUTS.parse} ms.`,
      signal
    );
    const checked = validatePluginData(fromVm(rawData, evaluated.realm));
    if (!checked.ok) throw new Error(checked.reason);
    return { detected: true, data: checked.reading, logs, progress };
  } finally {
    controller.abort();
    op.finish();
  }
}
function inferTraceKind(input) {
  if (input.network || input.parameter !== void 0) return "network";
  return input.trace.domain === "time" ? "waveform" : "spectrum";
}
async function runAnalysis(file, input, params = {}, options = {}) {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.analyses, evaluated.manifest.id, options.analysisId, "analyses");
  const callable = evaluated.functions.analyses?.[declaration.id];
  if (!callable) throw new Error(`Analysis "${declaration.id}" is missing its compute() handler.`);
  const kind = inferTraceKind(input);
  if (!declaration.accepts.includes(kind)) {
    throw new Error(`Needs a ${declaration.accepts.join(" or ")} trace.`);
  }
  if (declaration.secondTrace && !input.secondTrace) throw new Error(`Pick a trace for ${declaration.secondTrace.title}.`);
  const { secondTrace, ...single } = input;
  const passed = declaration.secondTrace && secondTrace ? { ...single, secondTrace } : single;
  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);
  const linkedDefaults = startingFormValues(declaration.params ?? {}, {
    settingsSchema: evaluated.manifest.settings,
    settings: pluginSettings
  });
  const checkedParams = validateFormValues(declaration.params ?? {}, { ...linkedDefaults, ...params });
  if (!checkedParams.ok) throw new Error(Object.values(checkedParams.errors).join(" "));
  const logs = [];
  const progress = [];
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const op = createOperationContext(signal, logs, progress, options, pluginSettings, evaluated.realm);
  try {
    const vmInput = toVm(passed, evaluated.realm);
    const vmParams = toVm(checkedParams.values, evaluated.realm);
    const rawResult = await withTimeout(
      Promise.resolve().then(() => callable.run.call(callable.target, vmInput, vmParams, op.ctx)),
      PLUGIN_CALL_TIMEOUTS.compute,
      `Plugin compute timed out after ${PLUGIN_CALL_TIMEOUTS.compute} ms.`,
      signal
    );
    const checked = validateAnalysisResult(fromVm(rawResult, evaluated.realm));
    if (!checked.ok) throw new Error(checked.reason);
    return { result: checked.value, logs, progress };
  } finally {
    controller.abort();
    op.finish();
  }
}
async function runExporter(file, input, exportOptions = {}, options = {}) {
  const { source, fileName } = readSourceFile(file);
  const evaluated = evaluatePluginSource(source, fileName, options);
  const declaration = pickContribution(evaluated.manifest.contributes.exporters, evaluated.manifest.id, options.exporterId, "exporters");
  const callable = evaluated.functions.exporters?.[declaration.id];
  if (!callable) throw new Error(`Exporter "${declaration.id}" is missing its export() handler.`);
  const pluginSettings = resolvePluginSettings(evaluated.manifest.settings, options.settings);
  const linkedDefaults = startingFormValues(declaration.options ?? {}, {
    settingsSchema: evaluated.manifest.settings,
    settings: pluginSettings
  });
  const checkedOptions = validateFormValues(declaration.options ?? {}, { ...linkedDefaults, ...exportOptions });
  if (!checkedOptions.ok) throw new Error(Object.values(checkedOptions.errors).join(" "));
  const logs = [];
  const progress = [];
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const op = createOperationContext(signal, logs, progress, options, pluginSettings, evaluated.realm);
  try {
    const vmInput = toVm(input, evaluated.realm);
    const vmOptions = toVm(checkedOptions.values, evaluated.realm);
    const rawResult = await withTimeout(
      Promise.resolve().then(() => callable.run.call(callable.target, vmInput, vmOptions, op.ctx)),
      PLUGIN_CALL_TIMEOUTS.export,
      `Plugin export timed out after ${PLUGIN_CALL_TIMEOUTS.export} ms.`,
      signal
    );
    const checked = validateExportResult(fromVm(rawResult, evaluated.realm));
    if (!checked.ok) throw new Error(checked.reason);
    const cleanedName = cleanPluginExportFileName(checked.value.fileName, input.name, declaration.fileExtension);
    return { result: checked.value, fileName: cleanedName, logs, progress };
  } finally {
    controller.abort();
    op.finish();
  }
}
function sampleTimeTrace(overrides = {}) {
  const points = 200;
  const sampleRate = 1e5;
  const x = new Float64Array(points);
  const y = new Float64Array(points);
  for (let i = 0; i < points; i += 1) {
    const t = i / sampleRate;
    x[i] = t;
    y[i] = Math.sin(2 * Math.PI * 1e3 * t);
  }
  return { id: "ch1", name: "Channel 1", domain: "time", x, y, yUnit: "V", ...overrides };
}
function sampleSpectrumTrace(overrides = {}) {
  const points = 101;
  const start = 5e7;
  const stop = 15e7;
  const x = new Float64Array(points);
  const y = new Float64Array(points);
  for (let i = 0; i < points; i += 1) {
    const f = start + (stop - start) * i / (points - 1);
    x[i] = f;
    const tone = -20 - 12 * ((f - 1e8) / 2e6) ** 2;
    y[i] = Math.max(-90, tone);
  }
  return { id: "spectrum", name: "Spectrum", domain: "frequency", x, y, yUnit: "dBm", ...overrides };
}
function sampleOnePortNetwork(overrides = {}) {
  const points = 61;
  const start = 27e6;
  const stop = 3e7;
  const f0 = 285e5;
  const bw = 8e5;
  const freqHz = [];
  const re = [];
  const im = [];
  for (let i = 0; i < points; i += 1) {
    const f = start + (stop - start) * i / (points - 1);
    freqHz.push(f);
    const u = 2 * (f - f0) / bw;
    const denom = 4 + u * u;
    re.push(u * u / denom);
    im.push(2 * u / denom);
  }
  return { name: "Sample Antenna", ports: 1, z0: 50, freqHz, s: { S11: { re, im } }, ...overrides };
}
function sampleTwoPortNetwork(overrides = {}) {
  const points = 41;
  const start = 8e8;
  const stop = 12e8;
  const f0 = 1e9;
  const bw = 1e8;
  const freqHz = [];
  const s11Re = [];
  const s11Im = [];
  const s21Re = [];
  const s21Im = [];
  for (let i = 0; i < points; i += 1) {
    const f = start + (stop - start) * i / (points - 1);
    freqHz.push(f);
    const u = 2 * (f - f0) / bw;
    const denom = 1 + u * u;
    s21Re.push(1 / denom);
    s21Im.push(-u / denom);
    s11Re.push(u * u / denom);
    s11Im.push(u / denom);
  }
  return {
    name: "Sample Filter",
    ports: 2,
    z0: 50,
    freqHz,
    s: {
      S11: { re: s11Re, im: s11Im },
      S21: { re: s21Re, im: s21Im },
      S12: { re: [...s21Re], im: [...s21Im] },
      S22: { re: [...s11Re], im: [...s11Im] }
    },
    ...overrides
  };
}
function sampleAnalysisInput(kind = "network", overrides = {}) {
  if (kind === "waveform") return { trace: sampleTimeTrace(), markers: [], ...overrides };
  if (kind === "spectrum") return { trace: sampleSpectrumTrace(), markers: [], ...overrides };
  const network = overrides.network ?? sampleOnePortNetwork();
  const parameter = overrides.parameter ?? "S11";
  const entry = network.s[parameter];
  const x = Float64Array.from(network.freqHz);
  const y = new Float64Array(network.freqHz.length);
  for (let i = 0; i < network.freqHz.length; i += 1) {
    const re = entry?.re[i] ?? 0;
    const im = entry?.im[i] ?? 0;
    const mag = Math.hypot(re, im);
    y[i] = 20 * Math.log10(Math.max(mag, 1e-12));
  }
  const trace = { id: parameter, name: `${network.name} ${parameter}`, domain: "frequency", x, y, yUnit: "dB" };
  return { trace, network, parameter, markers: [], ...overrides };
}
function sampleExportInput(overrides = {}) {
  return {
    name: "Pane 1",
    traces: [sampleSpectrumTrace()],
    networks: [sampleOnePortNetwork()],
    ...overrides
  };
}
function formatManifestSummary(manifest) {
  const lines = [
    `${manifest.name} (${manifest.id}) v${manifest.version} by ${manifest.author}`,
    `  apiVersion: ${manifest.apiVersion}${manifest.minAppVersion ? ` · minAppVersion: ${manifest.minAppVersion}` : ""}`,
    `  ${manifest.description}`
  ];
  const settingFields = Object.keys(manifest.settings ?? {}).length;
  if (settingFields > 0) {
    lines.push(`  settings: ${settingFields} ${settingFields === 1 ? "field" : "fields"}`);
  }
  for (const device of manifest.contributes.devices ?? []) {
    const transport = device.transport.kind === "websocket" ? `websocket :${device.transport.defaultPort}${device.transport.binary ? " (binary)" : ""}` : device.transport.kind === "serial" ? `USB serial, ${device.transport.baudRate} baud` : device.transport.kind;
    const fields = Object.keys(device.panel ?? {}).length;
    lines.push(`  device: ${device.id} ("${device.name}", ${transport}, ${fields} panel ${fields === 1 ? "field" : "fields"})`);
  }
  for (const parser of manifest.contributes.parsers ?? []) {
    lines.push(`  parser: ${parser.id} ("${parser.name}", ${parser.extensions.join(", ")}${parser.detect ? ", detect" : ""})`);
  }
  for (const analysis of manifest.contributes.analyses ?? []) {
    const params = Object.keys(analysis.params ?? {}).length;
    lines.push(`  analysis: ${analysis.id} ("${analysis.title}", accepts: ${analysis.accepts.join(", ")}, ${params} ${params === 1 ? "param" : "params"})`);
  }
  for (const exporter of manifest.contributes.exporters ?? []) {
    const opts = Object.keys(exporter.options ?? {}).length;
    lines.push(`  exporter: ${exporter.id} ("${exporter.title}", ${exporter.fileExtension}, ${opts} ${opts === 1 ? "option" : "options"})`);
  }
  for (const preset of manifest.contributes.presets ?? []) {
    lines.push(`  preset: ${preset.id} ("${preset.name}")`);
  }
  for (const mode of manifest.contributes.modes ?? []) {
    lines.push(`  mode: ${mode.id} ("${mode.name}", preset: ${mode.preset})`);
  }
  return lines.join("\n");
}
function runCli(args) {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    const text2 = [
      "Usage: node plugin-sdk/test-kit.mjs <plugin.js> [<plugin2.js> ...]",
      "Checks each plugin manifest with Mergen Scope rules and prints its declarations.",
      "Warning: runs plugin code in Node node:vm, which is not a security boundary.",
      "Do not run untrusted plugins with this tool."
    ].join("\n");
    console.log(text2);
    if (args.length === 0) process.exitCode = 1;
    return;
  }
  for (const file of args) {
    try {
      const manifest = loadPlugin(file);
      console.log(formatManifestSummary(manifest));
    } catch (error) {
      const reason = error instanceof Error && error.message ? error.message : String(error);
      console.error(`${file}: ${reason}`);
      process.exitCode = 1;
    }
  }
}
const isMain = process.argv[1] !== void 0 && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  runCli(process.argv.slice(2));
}
export {
  APP_VERSION,
  PLUGIN_FEATURES,
  connectDevice,
  createFakeLink,
  createFakeSerial,
  loadPlugin,
  loadPluginSource,
  runAnalysis,
  runExporter,
  runParser,
  sampleAnalysisInput,
  sampleExportInput,
  sampleOnePortNetwork,
  sampleSpectrumTrace,
  sampleTimeTrace,
  sampleTwoPortNetwork
};
