import {readFileSync, statSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {isMap, isScalar, isSeq, LineCounter, parseDocument, type Node, type YAMLMap} from 'yaml';
import {readScopedInvocationArtifact} from './invocation-input.ts';

export const contractFile = '.factory/contract.yaml';
const methods = ['code-inspection', 'grep', 'file-structure', 'lint-rule', 'import-contract'] as const;
const kinds = ['checkable', 'testable'] as const;
const confidences = ['low', 'medium', 'high'] as const;
/** What an open ambiguity leaves undecided for the ticket it names. */
const ambiguityTopics = ['input-format', 'state-model'] as const;

interface Provenance {
  stage: string;
  ticket: string | number;
}
interface ContractApi extends Provenance {
  name: string;
  kind: string;
  signature: string;
}
export type ContractInvariant = Provenance & {id: string; text: string} & (
  {kind: 'checkable'; method: typeof methods[number]} |
  {kind: 'testable'; test_tag: string}
);
/** Settled at planning with a decision, or open (no decision yet) about the named ticket's input format or state model. */
export type ContractAmbiguity = Provenance & {question: string; about?: typeof ambiguityTopics[number]} & (
  {decision: string; confidence: typeof confidences[number]; alternatives: string[]} |
  {decision?: undefined; alternatives?: string[]}
);

export interface ProjectContract {
  api: ContractApi[];
  invariants: ContractInvariant[];
  ambiguities: ContractAmbiguity[];
}

export class ContractFileReadError extends Error {
  constructor(file: string, cause: unknown) {
    super(`${file} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`, {cause});
  }
}

export function readContractFile<T>(file: string, decode: (source: string) => T, retained = false): T {
  try {
    if (retained) return decode(readScopedInvocationArtifact(dirname(file), file, basename(file), 'Evidence').toString('utf8'));
    if (!statSync(file).isFile()) throw Error('expected a regular file');
    return decode(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ContractFileReadError(file, error);
  }
}

export function loadProjectContract(repo: string): ProjectContract {
  return parseProjectContract(readContractFile(join(repo, contractFile), source => source));
}

export function parseProjectContract(source: string): ProjectContract {
  const lines = new LineCounter();
  const document = parseDocument(source, {lineCounter: lines, prettyErrors: false, strict: true});
  const fail = (offset: number, field: string, reason: string): never => {
    throw Error(`${contractFile} line ${lines.linePos(offset).line || 1}, ${field}: ${reason}`);
  };
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) fail(problem.pos[0], 'YAML', problem.message);

  const invalid = (node: Node | null | undefined, field: string, reason: string): never =>
    fail(node?.range?.[0] ?? 0, field, reason);

  function mapping(node: Node | null, field: string): YAMLMap<unknown, Node | null> {
    return isMap<unknown, Node | null>(node) ? node : invalid(node, field, 'expected a mapping');
  }

  function fieldPath(parent: string, name: string): string {
    return parent ? parent + '.' + name : name;
  }

  function required(map: YAMLMap<unknown, Node | null>, parent: string, name: string): Node {
    const pair = map.items.find(({key}) => isScalar(key) && key.value === name);
    if (!pair) return invalid(map, fieldPath(parent, name), 'required field');
    if (!pair.value) return invalid(isScalar(pair.key) ? pair.key : map, fieldPath(parent, name), 'required field');
    return pair.value;
  }

  function knownFields(map: YAMLMap<unknown, Node | null>, parent: string, fields: string[]) {
    for (const {key} of map.items) {
      if (!isScalar(key) || typeof key.value !== 'string')
        invalid(isScalar(key) ? key : map, parent || 'contract', 'expected a string field name');
      else if (!fields.includes(key.value))
        invalid(key, fieldPath(parent, key.value), 'unknown field');
    }
  }

  function list<T>(node: Node, field: string, item: (entry: Node | null, path: string) => T): T[] {
    if (!isSeq<Node | null>(node)) return invalid(node, field, 'expected a list');
    return node.items.map((entry, index) => item(entry, `${field}[${index}]`));
  }

  function string(node: Node | null, field: string): string {
    if (!isScalar(node) || typeof node.value !== 'string' || !node.value.trim())
      return invalid(node, field, 'expected a non-empty string');
    return node.value;
  }

  function choice<T extends string>(node: Node, field: string, choices: readonly T[]): T {
    const value = choices.find(option => isScalar(node) && option === node.value);
    return value ?? invalid(node, field, 'expected ' + choices.slice(0, -1).join(', ') + ' or ' + choices.at(-1));
  }

  function provenance(map: YAMLMap<unknown, Node | null>, field: string): Provenance {
    const stage = string(required(map, field, 'stage'), field + '.stage');
    const ticket = required(map, field, 'ticket');
    if (isScalar(ticket) && typeof ticket.value === 'number' && Number.isSafeInteger(ticket.value) && ticket.value > 0)
      return {stage, ticket: ticket.value};
    if (isScalar(ticket) && typeof ticket.value === 'string' && ticket.value.trim())
      return {stage, ticket: ticket.value};
    return invalid(ticket, field + '.ticket', 'expected a non-empty string or positive integer');
  }

  const root = mapping(document.contents, 'contract');
  const seen = new Set<string>();
  const api = list(required(root, '', 'api'), 'api', (node, field): ContractApi => {
    const entry = mapping(node, field);
    const name = string(required(entry, field, 'name'), field + '.name');
    const kind = string(required(entry, field, 'kind'), field + '.kind');
    const signatureNode = required(entry, field, 'signature');
    const signature = string(signatureNode, field + '.signature');
    if (/[\r\n\u2028\u2029]/.test(signature)) invalid(signatureNode, field + '.signature', 'expected one line');
    knownFields(entry, field, ['name', 'kind', 'signature', 'stage', 'ticket']);
    return {name, kind, signature, ...provenance(entry, field)};
  });
  const invariants = list(required(root, '', 'invariants'), 'invariants', (node, field): ContractInvariant => {
    const entry = mapping(node, field);
    const idNode = required(entry, field, 'id');
    const id = string(idNode, field + '.id');
    if (!/^INV-[1-9][0-9]*$/.test(id)) invalid(idNode, field + '.id', 'expected an ID like INV-1');
    if (seen.has(id)) invalid(idNode, field + '.id', 'duplicate invariant ID');
    seen.add(id);
    const text = string(required(entry, field, 'text'), field + '.text');
    const kind = choice(required(entry, field, 'kind'), field + '.kind', kinds);
    const evidenceField = kind === 'checkable' ? 'method' : 'test_tag';
    knownFields(entry, field, ['id', 'text', 'kind', evidenceField, 'stage', 'ticket']);
    const evidence = required(entry, field, evidenceField);
    const source = provenance(entry, field);
    return kind === 'checkable'
      ? {id, text, kind, method: choice(evidence, field + '.method', methods), ...source}
      : {id, text, kind, test_tag: string(evidence, field + '.test_tag'), ...source};
  });
  const ambiguities = list(required(root, '', 'ambiguities'), 'ambiguities', (node, field): ContractAmbiguity => {
    const entry = mapping(node, field);
    const has = (name: string) => entry.items.some(({key}) => isScalar(key) && key.value === name);
    const settled = has('decision');
    knownFields(entry, field, ['question', 'about', 'decision', 'confidence', 'alternatives', 'stage', 'ticket']);
    const question = string(required(entry, field, 'question'), field + '.question');
    // An open ambiguity names what it leaves undecided; a settled one may keep that topic.
    const about = settled && !has('about') ? undefined
      : choice(required(entry, field, 'about'), field + '.about', ambiguityTopics);
    const alternatives = () => list(required(entry, field, 'alternatives'), field + '.alternatives', string);
    if (!settled) {
      if (has('confidence')) invalid(entry, field + '.confidence', 'an open ambiguity has no decision to rate; add decision or remove confidence');
      return {question, ...(about ? {about} : {}), ...(has('alternatives') ? {alternatives: alternatives()} : {}), ...provenance(entry, field)};
    }
    return {
      question, ...(about ? {about} : {}),
      decision: string(required(entry, field, 'decision'), field + '.decision'),
      confidence: choice(required(entry, field, 'confidence'), field + '.confidence', confidences),
      alternatives: alternatives(),
      ...provenance(entry, field),
    };
  });
  knownFields(root, '', ['api', 'invariants', 'ambiguities']);
  return {api, invariants, ambiguities};
}

/** Ambiguities planning has not settled yet: they hold back the ticket they name. */
export function openAmbiguities(contract: ProjectContract): (ContractAmbiguity & {about: typeof ambiguityTopics[number]})[] {
  return contract.ambiguities.filter((item): item is ContractAmbiguity & {about: typeof ambiguityTopics[number]} =>
    item.decision === undefined && item.about !== undefined);
}

export interface TaggedTestResult {
  tags: readonly string[];
  status: 'not-run' | 'passed' | 'failed';
}
export interface ContractCoverage {
  proven: string[];
  pending: string[];
  missing: string[];
}

/** A checkable invariant uses a configured check named for its invariant ID. */
export function computeContractCoverage(
  contract: ProjectContract,
  configuredChecks: readonly {name: string}[],
  checkReceipts: readonly {name: string; exitCode?: number}[],
  testResults: readonly TaggedTestResult[],
  testResultsUnavailable = false,
): ContractCoverage {
  const configured = new Set(configuredChecks.map(check => check.name));
  const passing = new Set(checkReceipts.flatMap(check => check.exitCode === 0 ? [check.name] : []));
  const tags = new Set(testResults.flatMap(test => test.tags));
  const passingTags = new Set(testResults.flatMap(test => test.status === 'passed' ? test.tags : []));
  const coverage: ContractCoverage = {proven: [], pending: [], missing: []};
  for (const invariant of contract.invariants) {
    const {id} = invariant;
    const [present, passed] = invariant.kind === 'checkable'
      ? [configured.has(id), passing.has(id)]
      : [testResultsUnavailable || tags.has(invariant.test_tag), passingTags.has(invariant.test_tag)];
    coverage[!present ? 'missing' : passed ? 'proven' : 'pending'].push(id);
  }
  return coverage;
}
