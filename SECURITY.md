# Segurança

## Regras do projeto

- Nenhuma chave, token ou senha vai para o código, para commits, para
  URLs ou para logs. Tokens viajam só em header.
- Senhas de serviços (Google, Spotify etc.) são digitadas apenas na
  página oficial do serviço, nunca dentro do Jarvis.
- Ações que contatam terceiros (mensagem, e-mail, evento, fluxo) pedem
  confirmação falada antes de executar.
- O log de abertura exportável remove padrões óbvios de chave/token.

## Reportando uma vulnerabilidade

Se você encontrar um problema de segurança, abra uma issue descrevendo o
comportamento **sem incluir chaves, tokens ou dados pessoais reais**.
Se o problema envolver exposição de credencial, revogue a credencial no
serviço de origem primeiro e avise depois.
