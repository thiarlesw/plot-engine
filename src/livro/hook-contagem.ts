// Hook PostToolUse do escritor-agente: a cada Write/Edit no `rascunho.md` da run, devolve ao modelo a contagem de palavras
// do arquivo e o mínimo e o máximo do capítulo (additionalContext). O modelo não ganha Bash: quem roda o comando é a CLI.
// A contagem é a de `contarPalavras` (revisao.ts): 1 + sequências de espaço no texto aparado, 0 se vazio. Um teste confere
// que as duas não divergem. O script é inline (`node -e`), para não existir arquivo que o escritor possa editar.
/** Aspas simples para o shell: `'` dentro do texto vira `'\''`. */
function shellQuote(texto: string): string {
  return `'${texto.replaceAll("'", `'\\''`)}'`
}

// Sem aspas simples (vai entre aspas simples no shell). Argumentos: mínimo, máximo, caminho do rascunho da run.
export const SCRIPT_DA_CONTAGEM = [
  'let s="";',
  'process.stdin.on("data",d=>s+=d).on("end",()=>{',
  'let f="";try{f=JSON.parse(s).tool_input.file_path}catch(e){}',
  'const a=process.argv;',
  'if(typeof f!=="string"||f!==a[3])return;',
  'const t=require("fs").readFileSync(f,"utf8").trim();',
  'const n=t?1+(t.match(/\\s+/gu)||[]).length:0;',
  'console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:"rascunho.md: "+n+" palavras (mínimo "+a[1]+", máximo "+a[2]+")"}}))',
  '})',
].join('')

/** Bloco `hooks` do settings do escritor-agente. `rascunho` é o caminho absoluto do `rascunho.md` da run. */
export function hooksDoEscritorAgente(faixa: { min: number; max: number }, rascunho: string) {
  const comando = `${shellQuote(process.execPath)} -e ${shellQuote(SCRIPT_DA_CONTAGEM)} ${faixa.min} ${faixa.max} ${shellQuote(rascunho)}`
  return { PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: comando }] }] }
}
