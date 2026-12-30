import {readFileSync} from 'node:fs';
import {join} from 'node:path';

/**
 * A ready-made lint check or coverage setting that setup offers, or the running-app check. Installed suggestions name a tool
 * the repository already declares; the others say what a setup ticket would add, so setup never saves a command that cannot
 * run yet.
 */
export interface QualitySuggestion {
  kind:'lint'|'coverage'|'property tests'|'app evidence';
  tool:string;
  installed:boolean;
  /** lint: an entry for `checks`. */
  check?:{name:string;executable:string;args:string[]};
  /** coverage: the top-level `coverage` object. */
  coverage?:{executable:string;args:string[];report:string};
  /** For a tool or script the repository lacks: what the setup ticket adds. A coverage report path also belongs in .gitignore. */
  install?:string;
}

type Read=(file:string)=>string;

const lint=(tool:string,executable:string,args:string[],installed=true,install?:string):QualitySuggestion=>
  ({kind:'lint',tool,installed,check:{name:'lint',executable,args},...(install?{install}:{})});
const coverage=(tool:string,executable:string,args:string[],report:string,installed=true,install?:string):QualitySuggestion=>
  ({kind:'coverage',tool,installed,coverage:{executable,args,report},...(install?{install}:{})});

/**
 * A property test states one of the project's own rules, so there is no command to offer: a ticket writes the test and declares it as a
 * check of its own (#1173).
 */
const propertyTests=(library:string,installed:boolean):QualitySuggestion=>({kind:'property tests',tool:library,installed,install:(installed?
  `The project already has ${library}. Declare its property tests as checks of their own`:
  `Ask for one in a request, such as "back REFUND-001 with a property test". The ticket adds ${library} and declares the test as a check of its own`)+
  ': crucible setup checks add "<invariant> property test" --property -- <command>.'});

// Files that show a user something, by type alone: a hint, not proof. Documentation, reports and test pages are not the app.
const interfaceFile=/^(?!(?:.*\/)?(?:docs?|documentation|coverage|tests?|fixtures)\/).*(?:\.(?:[jt]sx|vue|svelte|astro|razor|cshtml|a?xaml)|(?:^|\/)index\.html)$/i;
const appEvidence:QualitySuggestion={kind:'app evidence',tool:'capture script',installed:false,
  install:'Write a script that starts the app and saves screenshots of its main screens, and set it as the top-level appEvidence command.'};

/**
 * Lint, coverage and property-test suggestions for the repository's stack, and the running-app check (#897) when it has a user interface.
 * Commands are portable: no absolute paths, no shell.
 */
export function suggestQualityChecks(repo:string,files:string[]):QualitySuggestion[]{
  return [...stackChecks(repo,files),...(files.some(file=>interfaceFile.test(file))?[appEvidence]:[])];
}

function stackChecks(repo:string,files:string[]):QualitySuggestion[]{
  const read:Read=file=>{try{return readFileSync(join(repo,file),'utf8');}catch{return '';}};
  const root=new Set(files.filter(file=>!file.includes('/')));
  if(root.has('package.json'))return node(read,root);
  if(root.has('go.mod'))return [lint('go vet','go',['vet','./...']),coverage('go test -cover','go',['test','-coverprofile=coverage.out','./...'],'coverage.out'),
    propertyTests('rapid',files.some(file=>/(?:^|\/)go\.mod$/.test(file)&&/^\s*(?:require\s+)?pgregory\.net\/rapid\s/m.test(read(file))))];
  if(root.has('Cargo.toml'))return [lint('cargo clippy','cargo',['clippy','--all-targets','--','-D','warnings']),
    propertyTests('proptest',files.some(file=>/(?:^|\/)Cargo\.toml$/.test(file)&&/^\s*(?:proptest\b|\[.*dependencies\.proptest\])/m.test(read(file))))];
  const projects=files.filter(file=>file.endsWith('.csproj'));
  if(projects.length)return dotnet(read,files,projects);
  if(files.some(file=>file.endsWith('.py')))return python(read,files,root);
  return [];
}

function node(read:Read,root:Set<string>):QualitySuggestion[]{
  let manifest:{scripts?:Record<string,unknown>;dependencies?:Record<string,unknown>;devDependencies?:Record<string,unknown>}={};
  try{manifest=JSON.parse(read('package.json'));}catch{return [];}
  const scripts=manifest.scripts??{},has=(name:string)=>typeof scripts[name]==='string'&&!!(scripts[name] as string).trim();
  const dependencies={...manifest.dependencies,...manifest.devDependencies};
  const suggestions:QualitySuggestion[]=[];
  if(has('lint'))suggestions.push(lint('npm run lint','npm',['run','lint']));
  else if(root.has('biome.json')||root.has('biome.jsonc')||'@biomejs/biome' in dependencies)suggestions.push(lint('Biome','npx',['biome','lint']));
  else if([...root].some(file=>/^(?:eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.(?:c?js|json|ya?ml))?)$/.test(file))||'eslint' in dependencies)
    suggestions.push(lint('ESLint','npx',['eslint','.']));
  else suggestions.push(lint('Biome','npx',['biome','lint'],false,
    'Add @biomejs/biome as a dev dependency with a biome.json, and fix or configure the findings it reports.'));
  const test=has('test:delivery')?['run','test:delivery']:['test'];
  if('c8' in dependencies&&(has('test')||has('test:delivery')))
    suggestions.push(coverage('c8','npx',['c8','--reporter=lcovonly','npm',...test],'coverage/lcov.info'));
  else if('nyc' in dependencies&&(has('test')||has('test:delivery')))
    suggestions.push(coverage('nyc','npx',['nyc','--reporter=lcovonly','npm',...test],'coverage/lcov.info'));
  else if(has('coverage'))suggestions.push(coverage('npm run coverage','npm',['run','coverage'],'coverage/lcov.info'));
  else if(has('test')||has('test:delivery'))suggestions.push(coverage('c8','npx',['c8','--reporter=lcovonly','npm',...test],'coverage/lcov.info',false,
    'Add c8 as a dev dependency; it measures the existing tests without changing them.'));
  if(has('test')||has('test:delivery'))suggestions.push(propertyTests('fast-check','fast-check' in dependencies));
  return suggestions;
}

function python(read:Read,files:string[],root:Set<string>):QualitySuggestion[]{
  const settings=files.filter(file=>/(^|\/)(?:pyproject\.toml|setup\.cfg|tox\.ini|requirements[^/]*\.txt)$/.test(file)).map(read).join('\n');
  const mentions=(tool:string)=>new RegExp(`(^|[\\s"'\\[,])${tool}(?:[<>=~!;\\[\\s"',]|$)`,'m').test(settings);
  const suggestions:QualitySuggestion[]=[];
  if(root.has('ruff.toml')||root.has('.ruff.toml')||/^\s*\[tool\.ruff/m.test(settings)||mentions('ruff'))
    suggestions.push(lint('Ruff','python',['-m','ruff','check','.']));
  else if(root.has('.flake8')||/^\s*\[flake8\]/m.test(settings)||mentions('flake8'))suggestions.push(lint('flake8','python',['-m','flake8']));
  else suggestions.push(lint('Ruff','python',['-m','ruff','check','.'],false,
    'Add ruff to the development dependencies with a [tool.ruff] section in pyproject.toml.'));
  const command=['-m','pytest','--cov','--cov-report=xml:coverage.xml'];
  suggestions.push(mentions('pytest-cov')?coverage('pytest-cov','python',command,'coverage.xml'):
    coverage('pytest-cov','python',command,'coverage.xml',false,
      'Add pytest and pytest-cov to the development dependencies; pytest also runs unittest tests.'),propertyTests('Hypothesis',mentions('hypothesis')));
  return suggestions;
}

function dotnet(read:Read,files:string[],projects:string[]):QualitySuggestion[]{
  const solutions=files.filter(file=>!file.includes('/')&&/\.slnx?$/.test(file));
  const target=solutions.length===1?solutions:solutions.length?undefined:projects.length===1?projects:undefined;
  const suggestions:QualitySuggestion[]=target?[lint('dotnet format','dotnet',['format',...target,'--verify-no-changes'])]:[];
  const tests=projects.filter(file=>/<IsTestProject>\s*true\s*<\/IsTestProject>|<PackageReference\b[^>]*\bInclude\s*=\s*["'](?:Microsoft\.NET\.Test\.Sdk|xunit|NUnit|MSTest)/i.test(read(file)));
  // One command covers one test project; several need an explicit coverage command.
  if(tests.length===1){
    const [project]=tests as [string];
    const args=['test',project,'--nologo','--collect','XPlat Code Coverage','--results-directory','TestResults/crucible-coverage'];
    const report='TestResults/crucible-coverage/*/coverage.cobertura.xml';
    suggestions.push(/<PackageReference\b[^>]*\bInclude\s*=\s*["']coverlet\.collector["']/i.test(read(project))
      ?coverage('coverlet','dotnet',args,report)
      :coverage('coverlet','dotnet',args,report,false,`Add the coverlet.collector package to ${project}.`));
  }
  if(tests.length)suggestions.push(propertyTests('FsCheck',tests.some(file=>/<PackageReference\b[^>]*\bInclude\s*=\s*["']FsCheck/i.test(read(file)))));
  return suggestions;
}
