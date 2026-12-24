# Hey Jarvis

Assistente pessoal de voz **open source e multiplataforma**, em português
brasileiro, que vive numa **pílula no topo da tela** e expande em painel.
Princípio do projeto: código aberto, mesma base web em todas as telas —
PC (Windows/macOS/Linux), celular (Android/PWA), TVs Samsung (Tizen), LG (webOS) e
Android TV, e central multimídia de carro com Android (Android Auto entra
de forma limitada, sem substituir o assistente do Google).

Tema padrão **HUD Jarvis ciano** (com **Matrix** e **Padrão** como opções),
**IA só na nuvem** e **sincronização só na nuvem**.

## Estado honesto (dezembro de 2026)

- **Fases 0–6 construídas**: fundação, voz, produtividade, cérebro na nuvem
  (Gemini gratuito por padrão), mídia/sistema, integrações (Spotify,
  YouTube, WhatsApp/WhatsApp Business via webhook, ecossistema Google,
  fluxos n8n), celular/TVs/carro com telemetria OBD2 + rede CAN, painéis
  personalizáveis, TV limpa sem propaganda com canais abertos e Samsung
  TV Plus, monitoramento do PC e melhorias de atividade ao vivo.
- **234/234 testes automatizados passando** (`npm test`), sintaxe conferida
  com `npm run check`.
- **Fase 7 em andamento**: instalador Windows pronto para clicar
  (electron-builder + NSIS, Release v0.9.0) e APK Android instalável
  (Capacitor, mesma base web, voz e notificações nativas), ambos com
  geração automática pelo GitHub Actions. Ainda pendentes: percepção
  de voz local (sherpa-onnx), pontes nativas (apps instalados/sintonizar
  canal na TV, Bluetooth OBD2/CAN no carro), assinaturas de loja
  (Windows/Android) e publicação nas lojas.

## Instalar no Windows (pronto para clicar)

1. Baixe `Hey-Jarvis-Setup-<versão>.exe` do
   [Release mais recente](https://github.com/emerson2026git/Jarvis-multiplataforma/releases)
   deste repositório.
2. Clique duas vezes e siga o instalador (não pede administrador;
   cria atalho na área de trabalho e no menu Iniciar, com desinstalador).
3. **Aviso SmartScreen**: o instalador ainda não tem assinatura digital
   (certificado é etapa separada, com custo), então o Windows pode dizer
   "O Windows protegeu o computador". Se você baixou daqui, clique em
   **Mais informações → Executar assim mesmo**.
4. O app abre como pílula no topo da tela. Atualizações futuras baixam
   em segundo plano e avisam quando estiverem prontas para reiniciar.

## Instalar no Android (APK pronto para tocar)

1. Baixe `Hey-Jarvis-Android-<versão>.apk` do
   [Release mais recente](https://github.com/emerson2026git/Jarvis-multiplataforma/releases)
   deste repositório, direto no celular.
2. Toque no arquivo e instale. O Android pede para permitir fontes
   desconhecidas para o app que baixou — permita só para este download.
3. **Aviso de assinatura**: o APK de teste é assinado com a chave de
   debug do CI, não com a assinatura da Play Store (etapa posterior,
   com conta de desenvolvedor). O Play Protect pode alertar por ser
   app fora da loja; baixe somente deste Release oficial.
4. Abra o Hey Jarvis, permita o microfone ao tocar em **Falar** e cole
   a chave Gemini gratuita em **Ajustes → Inteligência** (fica só no
   aparelho). Escuta contínua do chamado só com o app aberto: com a
   tela apagada o Android não deixa app comum ouvir sem parar.

## Arquitetura

Núcleos puros e testáveis em `src/core/` (intenções pt-BR, voz, cérebro,
produtividade, mídia, integrações, sincronização, carro, TV, monitoramento,
atividade), adaptadores trocáveis para provedor de IA, voz, sensores e
transporte, e casca Electron em `src/main/` + interface em `src/renderer/`.
Engenharia reversa de arquitetura dos melhores projetos open source de cada
camada, sem depender de nenhum projeto inteiro; licenças MIT/Apache
preferidas, com código, modelo e voz verificados separadamente.

Segredos nunca vão para o código: chaves ficam em variável de ambiente ou
campo local do aparelho (veja `.env.example`, só com nomes de variáveis),
tokens viajam só em header e senha de serviço só é digitada na página
oficial dele.

## Licença

[MIT](LICENSE) © 2026 Emerson Souza Ferreira. Contribuições: veja
[CONTRIBUTING.md](CONTRIBUTING.md). Segurança: veja [SECURITY.md](SECURITY.md).

---

## Detalhes por fase

## Como rodar no Windows

Pré-requisito: [Node.js LTS](https://nodejs.org) instalado.

```powershell
cd hey-jarvis
npm install
npm start
```

O app abre como uma pílula centralizada no topo da tela, sempre por cima das
outras janelas. Clique nela para expandir o painel; clique de novo para recolher.

- **Ctrl+Espaço** — push-to-talk: abre o painel e sinaliza “ouvindo”
  (reconhecimento de voz real entra na Fase 1; por enquanto foca o campo de comando).
- Para fechar: feche pela barra de tarefas/Alt+F4 com o painel focado, ou
  encerre o processo. (Menu de bandeja entra em fase posterior.)

Também roda em Linux/macOS para teste (`npm install && npm start`), mas o
alvo principal é Windows 10/11.

## Testes

```bash
npm test    # testes do motor de intenções (node --test, sem Electron)
npm run check  # sintaxe de todos os arquivos JS
```

## Estrutura

```
hey-jarvis/
├── package.json          # scripts start/dev/test/check/dist:win + config do electron-builder
├── .env.example          # modelo das variáveis da nuvem (SEM chaves reais)
├── src/
│   ├── main/
│   │   ├── main.js       # janela pílula/painel, hotkey global, IPC
│   │   ├── preload.js    # ponte segura renderer <-> main
│   │   ├── store.js      # persistência local em JSON (userData/state.json)
│   │   └── system.js     # sensores reais do PC por plataforma (temperatura/uptime/RAM/cada disco/CPU)
│   ├── core/
│   │   ├── intents.js    # motor de intenções pt-BR por regras (puro e testável)
│   │   ├── productivity.js # Fase 2: tarefas/prazos, hábitos/streak, timers, lembretes/soneca, notas, resumo, desfazer
│   │   ├── brain.js      # cérebro: personalidade, memória, histórico, roteamento
│   │   ├── cloud-provider.js # adaptador IA na nuvem (presets Gemini/OpenAI-compatível)
│   │   ├── gemini-tts.js # voz Gemini TTS (Fola), PCM→WAV, fallback p/ navegador
│   │   ├── media.js      # Fase 4: clima (Open-Meteo), notícias (RSS), cotação, música, diagnóstico, imersivo
│   ├── monitor.js    # monitoramento do PC: temperatura, tempo ligado, memória interna, cada disco, alertas e gráfico
│   │   ├── integrations.js # Fase 5/5b: Spotify, YouTube/YT Music/MySpoti, WhatsApp+Business, ecossistema Google, fluxos n8n
│   │   ├── activity.js   # atividade ao vivo, pensando imediato, warm-up econômico e log de abertura
│   │   ├── platform.js   # Fase 6: modos PC/celular/TV/carro, telas 7/9/10" horizontal/vertical (detecção automática), foco do controle remoto, PWA
│   │   ├── sync.js       # Fase 6: sincronização só na nuvem (fila offline, última escrita vence)
│   │   ├── car.js        # Fase 6: telemetria completa OBD2 + rede CAN, velocímetro/RPM, alertas, varredura e painéis do modo carro (clássico/mapa/esportivo/telemetria/Meu painel personalizável)
│   │   ├── voice.js      # núcleo puro da voz: chamado, estados, erros
│   │   └── position.js   # posição da pílula: 6 posições, padrão central superior
│   └── renderer/
│       ├── index.html    # pílula + painel
│       ├── styles.css    # temas Padrão / Matrix / HUD Jarvis
│       └── renderer.js   # abas, ajustes, execução dos comandos
└── test/
    ├── intents.test.js / intents-voz.test.js
    ├── productivity.test.js  # Fase 2
    └── voice.test.js / position.test.js / brain.test.js / gemini.test.js / media.test.js / integrations.test.js
```

## O que já funciona (Fase 0)

- Janela transparente, sem moldura, always-on-top, pílula que expande em painel.
- Abas **Início, Tarefas, Hábitos, Timers, Música e Ajustes**.
- Ajustes com os menus Perfil, Aparência, Voz, Som, Lugares favoritos,
  Aplicativos, Inteligência, Carro, Alta velocidade, Atualizações e Sistema
  (**Aparência e Voz funcionais**; demais simples/placeholder).
- Temas **HUD Jarvis ciano (padrão), Matrix e Padrão**, persistidos.
- **Posição da pílula** em Ajustes → Aparência: esquerda/central/direita ×
  superior/inferior (padrão **central superior**), persistida; a janela
  encosta na borda escolhida da área útil e o painel abre para dentro da
  tela (para baixo no topo, para cima embaixo).
- Comandos por regras em pt-BR: timer, lembrete, anotar tarefa, porcentagem e
  cálculo simples, tema, hábito de água, abrir aba, ajuda. Comando
  desconhecido vai para o cérebro na nuvem (Fase 3).
- **Fase 4 — mídia e sistema, tudo sem chave:** clima real via **Open-Meteo**
  (cidade em Ajustes → Lugares favoritos; "vai chover amanhã em São Paulo?"),
  notícias via **RSS público** (G1/Agência Brasil/UOL), cotação via
  **AwesomeAPI** (dólar/euro/bitcoin), diagnóstico com CPU/memória/disco/
  bateria, widgets no Início (clima, próxima tarefa/lembrete, música) e
  **modo imersivo** (relógio HUD em tela cheia). **Monitoramento do
  PC/Notebook** (aba Monitor + cartão no Início, ao vivo): temperatura do
  equipamento quando o sistema expõe sensor, tempo ligado, memória interna
  e **cada disco** com barra, histórico em gráfico e alertas falados por
  limiar configurável — "monitoramento do computador", "qual a temperatura
  do computador?", "há quanto tempo o computador está ligado?", "quanto de
  memória está usando?", "como estão os discos?". Sem sensor acessível,
  diz "não disponível neste equipamento", sem inventar número. Música: camada Spotify
  preparada e trocável — comandos registram o pedido e deixam a busca
  pronta; conectar a conta (login) é a Fase 5, sem prometer play real.
- Persistência local de tarefas, hábitos, timers, lembretes e configurações.
- Hotkey global **Ctrl+Espaço** (push-to-talk) com estado “ouvindo”.

## Chaves da nuvem (IA e voz premium)

Nenhuma chave vai no código nem é digitada dentro do app desktop. Defina as
variáveis de ambiente (ver `.env.example`, só nomes):

- `GEMINI_API_KEY` — chave gratuita do Google AI Studio (preset padrão
  "Gemini gratuito": cérebro `gemini-3.5-flash-lite` + voz
  `gemini-3.8-flash-tts`, voz prebuilt **Fola**; mesma chave p/ os dois)
- `HEY_JARVIS_AI_API_KEY` — alternativa p/ provedor OpenAI-compatível
- `HEY_JARVIS_AI_PROVIDER` — `gemini` (padrão) ou `openai`
- `HEY_JARVIS_AI_BASE_URL` / `HEY_JARVIS_AI_MODEL` — endpoint/modelo opcionais
  (vazios = padrões do preset escolhido em Ajustes → Inteligência)

A chamada à nuvem sai do processo principal; a interface só sabe se a chave
existe (“configurada/não configurada” em Ajustes → Inteligência). O arquivo
`.env` está no `.gitignore`. Nunca compartilhe a chave em chat.

## Instalador Windows (caminho, fase posterior)

A configuração do [electron-builder](https://www.electron.build) já está no
`package.json`. Em uma máquina Windows (ou CI Windows):

```powershell
npm install
npm run dist:win   # gera o instalador NSIS em dist/
```

Assinatura de código (para evitar o aviso do SmartScreen) fica para a Fase 7.

## Próximas fases

1. **Voz:** wake word local “Hey Jarvis” (detector próprio gravando a voz),
   reconhecimento de fala e TTS de qualidade.
2. **Produtividade completa:** prioridades/subtarefas/repetição, alarmes,
   Pomodoro, notas por voz, clipboard, textos rápidos.
3. **IA na nuvem:** cérebro conectado ao motor de intenções, memória/mapa,
   vários pedidos numa frase, personalidades.
4. **Mídia e sistema:** Spotify real, clima/notícias/câmbio reais,
   diagnóstico/limpeza do PC, widgets, modo imersivo.
5. **Integrações:** ✅ Spotify (OAuth PKCE), WhatsApp via webhook/n8n,
   Google Agenda/Drive e fluxos genéricos n8n/Make/Zapier, sempre com
   confirmação falada antes de falar com terceiro. Fluxos n8n de TTS/briefing
   prontos para importar na pasta de entregas (`fase-5-integracoes.md`).
6. **Mobile + TV + sincronização na nuvem:** apps iOS/Android e TVs
   (Samsung Tizen, LG webOS, Android TV) companheiros.
7. **Acabamento:** onboarding completo, personalização total, instalador
   assinado e atualização automática.

## Fase 1 — Voz (camada atual)

Pipeline no espírito OVOS/Rhasspy (listener -> STT -> intenção -> TTS),
com peças trocáveis:

- `src/core/voice.js` — núcleo puro e testável: detecção do chamado
  "Hey Jarvis"/"Ei Jarvis" em transcrições (sensibilidade baixa/média/alta),
  limpeza do comando, máquina de estados
  (ocioso/ouvindo/escutando chamado/pensando/falando/erro), escolha de voz
  pt-BR, mensagens de erro e regra de reinício da escuta contínua.
- `src/renderer/voice.js` — adaptador com interface fixa
  (`startPushToTalk`, `setWakeListening`, `speak`, `stop`, callbacks).
  Implementação imediata: Web Speech API (STT/TTS pt-BR do navegador).
- **Ponto de troca:** no app desktop/mobile empacotado, este adaptador é
  substituído por sherpa-onnx (Apache-2.0: KWS/wake word, VAD, STT e TTS
  locais em Windows/Android/iOS), mantendo a mesma interface e o mesmo
  núcleo. Percepção local, cérebro na nuvem (Fase 3).

Testes: `npm test` cobre intenções + voz (wake word, estados, adaptador
com navegador falso).

## Fase 3 — Cérebro na nuvem (camada atual)

Roteamento no espírito do Leon (skill determinística primeiro) com
personalidade/memória/histórico no espírito do OpenJarvis:

- Comando local conhecido executa no aparelho, sem custo e sem internet.
- Pergunta livre vai para a IA na nuvem (adaptador compatível com API
  estilo OpenAI chat completions; endpoint/modelo configuráveis em
  Ajustes → Inteligência ou por variável de ambiente) e a resposta é falada.
- Memória do usuário injetável (Ajustes → Inteligência, um fato por linha)
  e histórico curto de conversa (12 mensagens).
- Sem chave/sem internet/chave inválida/limite: mensagem clara em
  português e comandos locais seguem funcionando.
- Documento da fase, com passo a passo da chave e custo estimado:
  `fase-3-cerebro-nuvem.md` na pasta de entregas do projeto.

Testes: `npm test` cobre intenções + voz + posição + cérebro/adaptador
com provedor falso (mock), sem rede nem chave real.


## O que já funciona (Fase 2 — produtividade completa)

- **Tarefas** com prazo falado (“anota comprar café amanhã”, “pagar boleto
  dia 25”, “reunião sexta às 15h”), listar pendentes/atrasadas, concluir,
  adiar, apagar **com confirmação** e **desfazer**.
- **Hábitos** criáveis por voz, marcar feito hoje, **sequência (streak)** e
  meta de água integrada.
- **Múltiplos timers nomeados** com pausar/continuar/cancelar; **lembretes**
  em horário falado (“me lembra às 15h de…”, “amanhã de manhã”) com aviso
  visual + voz e **soneca** de 5 minutos.
- **Notas rápidas** por voz com busca (“busca nas notas por vídeo”).
- **Resumo do dia** local (“como está meu dia?”), sem custo de nuvem.
- Abas Tarefas/Hábitos/Timers/Notas funcionais no painel; estado persistido
  no app (migração automática do formato antigo) e em memória no HTML único.
- Núcleo puro em `src/core/productivity.js`, embutido fielmente no HTML
  testável. Detalhes e comandos: `fase-2-produtividade.md` na pasta do goal.

## Fase 5 — Integrações (camada atual)

Conectores trocáveis em `src/core/integrations.js`, configurados em
**Ajustes → Integrações**: um cartão por serviço com botão grande
**Conectar**. **Limite honesto desta versão de teste: ainda não é só
usuário e senha** — Google/Spotify exigem um cadastro único do app
pessoal antes do primeiro login. Tocando em Conectar sem Client ID, o
cartão abre um **assistente guiado** (passos numerados em português
simples, link oficial de cadastro, nome `Hey Jarvis` e Redirect URI
`http://127.0.0.1:8888/callback` prontos para copiar e já
pré-preenchidos aqui, um único campo para colar o Client ID com
validação). Depois do cadastro, o Conectar abre a página oficial — é
lá que o usuário digita usuário e senha, uma vez, e autoriza; a senha
nunca passa pelo Jarvis. A coleta automática busca sozinha
nome/foto/serviços (Google) e nome/plano/aparelhos (Spotify) e preenche
os Ajustes. Na versão empacotada/publicada (Fase 7) o cadastro vem
pronto e sobra só o botão Conectar. Token que volta/webhook ficam em
"opções avançadas", recolhido. Desconectar apaga tokens e perfil
coletado. URLs/tokens só no aparelho; token sempre em header, nunca na
URL/log/chat:

- **Spotify** via OAuth PKCE (Client ID do app do usuário; play exige
  Premium + aparelho ativo) ligado à camada de música da Fase 4.
- **WhatsApp** via webhook do fluxo n8n dele — "manda no WhatsApp para o
  João dizendo…" lê de volta e só envia depois do "confirma".
- **Google Agenda/Drive** via OAuth: listar compromissos, criar evento
  (com confirmação) e buscar arquivos.
- **Fluxos genéricos** n8n/Make/Zapier por nome falável: "dispara o fluxo
  briefing" (com confirmação). Fluxos n8n de TTS Gemini (voz Fola) e
  briefing falado, prontos para importar sem nenhuma chave no JSON, estão
  na pasta de entregas junto do documento `fase-5-integracoes.md`.


## Melhorias inspiradas no Leon alpha 37–39

Arquitetura nossa, sem copiar código: **linha do tempo ao vivo** quando o
Jarvis trabalha (nuvem, clima/notícias, sincronização, varredura do carro),
com etapas aguardando/fazendo/pronto/erro e porcentagem só quando há
progresso real; **sinal de “pensando” imediato** ao terminar de ouvir ou
digitar; **conexão antecipada econômica** ao Gemini enquanto digita/fala
(HEAD na origem, sem chave, sem chamar o modelo e sem gastar cota, com
trava de repetição); e **base do launcher** com etapas de abertura e log
local exportável se algo falhar. Detalhes em
`melhorias-leon-atividade-abertura.md` na pasta de documentos do projeto.
