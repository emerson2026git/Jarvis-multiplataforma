# Contribuindo

Obrigado pelo interesse no Hey Jarvis!

## Princípios

- **Open source e multiplataforma**: a mesma base web roda em PC, celular,
  TVs (Samsung Tizen, LG webOS, Android TV) e central multimídia Android.
- **Arquitetura por camadas**: núcleos puros e testáveis em `src/core/`,
  adaptadores trocáveis para voz, nuvem, integrações e sensores.
- **Honestidade de estado**: o que não foi validado no mundo real é dito
  como não validado. Sem número inventado, sem promessa sem lastro.
- **Segredos nunca no código**: chaves e tokens ficam só no aparelho do
  usuário (variável de ambiente ou campo local), nunca em commit, chat,
  URL ou log.

## Como contribuir

1. Rode os testes antes e depois da sua mudança: `npm test` e
   `npm run check`. Os dois precisam continuar verdes.
2. Mudança de comportamento vem com teste novo em `test/`.
3. Prefira dependências com licença MIT/Apache e verifique a licença de
   código, modelo e voz separadamente antes de propor uma peça nova.
4. Textos da interface e respostas do assistente em português brasileiro,
   curtos e faláveis.

## O que ainda não existe

A Fase 7 (instalador pronto para clicar, percepção de voz local, pontes
nativas de TV/carro, publicação em lojas) está pendente. Contribuições
nessa direção são bem-vindas, mas alinhe antes numa issue para não
duplicar trabalho.
