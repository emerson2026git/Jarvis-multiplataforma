# Changelog

## 0.9.0 — Fase 7: instalador Windows (2026-12-24)

- Instalador Windows pronto para clicar (electron-builder + NSIS, x64):
  nome e ícone do Hey Jarvis, atalho na área de trabalho e no menu Iniciar,
  desinstalador, instalação por usuário (sem pedir administrador) e opção
  de escolher a pasta.
- Workflow do GitHub Actions (`.github/workflows/windows-installer.yml`)
  gera o `.exe` num runner Windows a cada tag `v*` ou manualmente, roda os
  testes antes e anexa o instalador ao Release da tag.
- Atualização em segundo plano preparada com `electron-updater` apontando
  para GitHub Releases: baixa sozinha e avisa quando estiver pronta para
  reiniciar. Só funciona depois do primeiro Release publicado.
- Aviso honesto: o instalador ainda **não tem assinatura digital**
  (certificado é etapa separada, com custo), então o Windows SmartScreen
  pode mostrar "O Windows protegeu o computador" na primeira abertura.
  Para instalar mesmo assim: **Mais informações → Executar assim mesmo**.
  Baixe somente do Release oficial deste repositório.

## 0.8.7 — Melhorias de atividade e abertura (2026-12-23)

- Linha do tempo ao vivo das etapas, conexão antecipada econômica ao
  Gemini, sinal imediato de "pensando" e base do launcher com etapas
  visíveis e log local de abertura sem segredos. 229/229 testes.

## 0.8.0–0.8.6 — Fases 0–6 (2026-12-19 a 2026-12-22)

- Fundação (pílula/painel/temas), voz "Hey Jarvis", produtividade,
  cérebro na nuvem (Gemini), mídia/sistema, integrações e ecossistema
  Google/Spotify/WhatsApp, celular/TVs/carro com telemetria OBD2 + CAN,
  painéis personalizáveis, TV limpa com canais e monitoramento do PC.
