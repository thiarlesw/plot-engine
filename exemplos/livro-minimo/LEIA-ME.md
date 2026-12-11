# Livro mínimo (exemplo)

Pasta inventada, sem prosa de livro real, no formato mínimo que o motor
aceita: `livro.json`, `CANON.md`, `VOZ.md` com trechos de exemplo da voz em
citação (linhas com `>`), um plano global e a seção de cada capítulo no
mapa.

Para conferir com o motor (sem gastar nenhuma chamada de modelo):

1. Copie esta pasta para dentro da pasta de livros que você configurou em
   `PLOT_LIVROS_DIR`, mantendo o nome `livro-minimo`.
2. Ela precisa ser a raiz de um repositório git próprio:

   ```sh
   cd "$PLOT_LIVROS_DIR/livro-minimo"
   git init
   git add -A && git commit -m base
   ```

3. A conferência é o primeiro passo de toda run: se `livro.json`, cânone,
   voz ou plano estiverem errados, o motor bloqueia **antes** de chamar
   qualquer modelo e devolve a lista de bloqueios em português. O teste
   `tests/exemplo-minimo.test.ts` deste repositório copia esta pasta,
   inicializa o git nela e prova que `conferirLivro` não bloqueia nada.
