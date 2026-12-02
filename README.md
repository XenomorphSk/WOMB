# WOMB — útero de jogos

Uma engine de jogos 2D/3D **guiada por IA**. O Womb é uma central que conecta o **Claude Code**, o **Codex** ou a
**API da OpenRouter** a uma engine própria. Você descreve o jogo, anexa assets (texturas, áudios, modelos, animações)
e vai guiando. A IA escreve o código dentro da estrutura do Womb, e o preview atualiza ao vivo.

```
npm install
npm start            # → http://127.0.0.1:4777
```

Requisitos: Node 20+, git (para os checkpoints) e pelo menos um destes:
- `claude` (Claude Code CLI), logado
- `codex` (Codex CLI), logado
- uma chave da OpenRouter (⚙ Configurações no editor, ou `OPENROUTER_API_KEY`)

## Como funciona

```
┌──────────── Editor (browser) ────────────┐        ┌──────── server/ (Node) ────────┐
│ assets  │  preview ao vivo   │  chat IA    │ ─────▶ │ projetos · uploads · git        │
│ código  │  console de erros  │  anexos     │ ◀───── │ live-reload (fs.watch + SSE)    │
└──────────────────────────────────────────┘ NDJSON  │ providers:                      │
                                                     │   claude -p --output-format …   │
                                                     │   codex exec --json / resume    │
                                                     │   OpenRouter + tools de arquivo │
                                                     └───────────────┬─────────────────┘
                                                                     ▼
                                     projects/<jogo>/  index.html · src/ · assets/ · CLAUDE.md/AGENTS.md
                                                                     │ importa
                                                                     ▼
                                     engine/  core · 2d · 3d · anim (runtime no browser, three.js r170)
```

- **Cada projeto** é uma pasta em `projects/` com `index.html`, `src/main.js` e `assets/{textures,audio,models,animations,video,fonts,data,misc}`.
- O guia da engine (`docs/WOMB_AI_GUIDE.md`) é copiado para o projeto como **CLAUDE.md** e **AGENTS.md**. O Claude Code e o
  Codex leem esse arquivo sozinhos. A OpenRouter recebe o guia como system prompt.
- A conversa continua entre mensagens (`--resume` no Claude Code, `exec resume` no Codex, histórico de mensagens na OpenRouter).
  Use **nova conversa** para zerar o contexto.
- **Checkpoints:** cada resposta da IA vira um commit git no projeto. Em ⟲ Histórico você volta a qualquer ponto sem perder nada.
- **Erros do jogo:** erros e logs do preview chegam ao console do editor. **🩺 Pedir pra IA corrigir** manda os erros para a IA.
- **Exportar:** gera executáveis em `exports/<jogo>/` (detalhes abaixo).

## A engine

| módulo | conteúdo |
|---|---|
| `womb` | `Game` (loop fixo + variável, cenas, timers/tweens), `Input` (ações, eixos, gamepad, pointer lock), `Assets` (png/jpg, áudio, glb/gltf/vrm, fbx, obj, bvh, hdr, fontes, json), `AudioSystem` (buses, música com crossfade, **SFX procedurais**), `UI` (HUD em DOM), math (`Spring`, `damp`, `Ease`, PRNG com seed) |
| `womb/2d.js` | `Renderer2D` (resolução virtual, pixel-perfect), `Camera2D` (follow com deadzone, bounds, shake), `Sprite`/`SpriteSheet`/`AnimatedSprite` (eventos por frame), `pixelArt()`, `Tilemap` (strings ou Tiled), `Physics2D` (AABB, one-way, coyote time), `Particles2D` |
| `womb/3d.js` | `World3D` (PBR, ACES, sombras suaves, céu, fog, bloom/SSAO), `ThirdPersonCamera` (colisão, zoom, gamepad), `CharacterController` (degraus, rampas, deslize na parede), `Humanoid` (manequim procedural com esqueleto compatível com Mixamo + 11 clips), `Blocks`/`gridTexture` para greybox |
| `womb/anim.js` | o sistema de animação (abaixo) |
| `womb/mocap.js` | captura de movimento por vídeo (abaixo) |

### Animação 3D (nível AAA)

Pipeline por frame: **grafo e camadas → máscaras por osso / aditivo → inertialization → ossos → pós-processamento (IK, molas)**

- **Grafo de animação** com nós aninháveis: `ClipNode`, `BlendSpace1D`, `BlendSpace2D` (gradient band), `StateMachine`
  hierárquica, `BlendNode`, `RandomNode` (variações de idle, combos).
- **Locomoção sincronizada:** blend spaces compartilham a fase normalizada, então os pés não "escorregam" na mistura andar↔correr.
- **Transições** por crossfade (curva smoothstep) ou **inertialization** quíntica (técnica de Gears of War / UE5): a troca é
  instantânea e o offset decai respeitando a velocidade da pose anterior. Condições por trigger, bool, expressão
  (`'speed > 2'`) ou função, com `exitTime`, prioridade e transições a partir de qualquer estado (`'*'`).
- **Camadas** override/aditivas com **máscaras por osso** ponderadas (atacar correndo, mirar, respirar, inclinar nas curvas).
- **Root motion** (velocidade linear em loops e translação completa em one-shots) convertido para o espaço do mundo.
- **Eventos/notifies** (pegadas, hit frames) disparados só pelo clip dominante da mistura.
- **IK:** `TwoBoneIK` analítico com pole, `FootIK` (raycast, desce a pélvis, alinha o pé à normal), `LookAtIK` distribuído
  pela coluna com limites, `CCDIK` para correntes.
- **Spring bones** (estilo VRM: cabelo, capas, caudas) com colisores esféricos e vento.
- **Retargeting** em espaço do mundo, por nome canônico (Mixamo/UE/Unity), com escala do quadril.
- **ClipBuilder:** cria animações em código (Euler sobre a pose de repouso, keys Catmull-Rom). É assim que a IA cria golpes,
  emotes e reações quando não há arquivos de animação.
- **`gaitClip`:** andar e correr procedurais gerados por trajetória dos pés + IK de duas juntas. O pé de apoio recua
  exatamente na velocidade do corpo, então não escorrega. Tem contato de calcanhar, rolagem até a ponta do pé, altura do
  passo, casamento de velocidade no pouso e fase de voo na corrida.
- **`groundClip`:** passe de contato com o chão que serve para qualquer clip. Põe o pé de apoio em y = 0 (sem afundar nem
  flutuar), detecta contatos, reconstrói o deslocamento a partir dos pés plantados e trava os pés com IK.

Validação numérica (`Humanoid`): escorregamento do pé plantado caiu de 1.16 para 0.03 m/s no andar. Root motion de andar e
correr a 1.33 e 3.54 m/s (alvo 1.4 e 3.6, já contando a aceleração),
no máximo 3.7°/frame numa transição inertializada, foot IK com 0.200 m de diferença exata num degrau de 0.2 m, look-at
com 0.1° de erro, retarget com erro máximo de 0.7°.

### Mocap por vídeo (🎥 Mocap)

Qualquer vídeo de uma pessoa vira animação 3D pronta para o jogo, sem roupa de captura nem marcadores. O processamento é
local, no navegador.

1. Escolha um vídeo do projeto, envie um novo ou **grave pela webcam**.
2. **Analisar:** o MediaPipe Pose Landmarker (lite/full/heavy) extrai 33 pontos 3D por quadro. A busca é quadro a quadro,
   então o resultado não depende da velocidade de reprodução. O modelo é baixado uma vez para `.womb/models` e a análise
   fica em cache.
3. **Solver:**
   - Preenche lacunas por oclusão e suaviza sem atraso (mediana + gaussiana).
   - Calcula a rotação de cada osso comparando o referencial medido no vídeo com o mesmo referencial na pose de repouso do
     rig. Funciona em qualquer humanoide, em T ou A pose (Womb Humanoid, Mixamo, VRM…).
   - Obtém a trajetória da raiz por mínimos quadrados de perspectiva completa (corpo 3D × projeção 2D).
   - Alinha a frente do personagem, acha o chão e os contatos, trava os pés com IK e, se você quiser, encontra o melhor
     ciclo e gera um **loop perfeito**.
4. Compare o vídeo com o esqueleto 2D lado a lado com o personagem 3D, ajuste a suavização, o root motion e o loop, e
   **salve** em `assets/animations/<Nome>.anim.json`. No jogo: `game.assets.load({ Danca: 'assets/animations/Danca.anim.json' })`.
5. **🎭 Ao vivo:** a webcam controla o personagem em tempo real (filtro One-Euro), também disponível via `LiveMocap` na API.

Validação:
- **Landmarks sintéticos:** erro médio de 0.2 a 1.6 cm por articulação.
- **Vídeo renderizado de uma caminhada (1.4 m/s):** pessoa detectada em 120 de 121 quadros, velocidade reconstruída de
  1.33 m/s e loop encontrado com 3 ciclos.

Dicas: corpo inteiro no quadro, câmera parada, boa luz, uma pessoa só.

## Exportação (⇪ Exportar)

| alvo | saída | como |
|---|---|---|
| Web | `exports/<jogo>/web/` | pasta estática com a engine e o three.js podado (itch.io, GitHub Pages, qualquer servidor) |
| Windows x64 | `<jogo>-windows.zip` com `<jogo>.exe` | runtime Electron oficial + o jogo servido pelo esquema `app://` |
| Linux x64 / ARM64 | `<jogo>-linux.tar.gz` | idem; o `<jogo>.sh` resolve o sandbox em distros que restringem user namespaces |
| Android | `<jogo>.apk` assinado | WebView em tela cheia servindo os assets em `https://appassets.androidplatform.net`, **sem Gradle nem Android Studio**: aapt2, ecj, d8, zipalign e apksigner |

- As ferramentas são baixadas uma única vez para `.womb/toolchains`: Electron (cerca de 110 MB por plataforma) e Android
  build-tools + platform 34 (cerca de 120 MB).
- O Android precisa de **Java** (JRE 11+) instalado. O APK é assinado com uma chave de debug: serve para instalar e
  testar, mas para a Play Store assine com a sua chave.
- O `womb.json` aceita `"version"` e `"orientation"`. Um `icon.png` na raiz do projeto vira o ícone do app.
- Para celular, os templates já chamam `input.touchControls()`, que mostra um analógico virtual e botões só em telas de toque.

## Templates

- **3D:** demonstra o sistema inteiro: manequim com blend de locomoção e root motion, pulo, queda e aterrissagem
  inertializados, agachar, aceno (camada mascarada), soco, inclinação aditiva nas curvas, foot IK em escadas, rampa e
  pedras, cabeça seguindo um orbe, rabo de cavalo com física e passos com som. F1 mostra o estado do grafo.
- **2D:** plataforma com pixel art procedural, tilemap, física com coyote time e jump buffer, plataformas one-way,
  partículas, squash & stretch, moedas, espinhos e câmera com deadzone.

## Dicas para guiar a IA

- Comece com a ideia geral. Depois peça uma coisa por vez ("adicione inimigos que patrulham", "deixe o pulo mais pesado").
- Envie modelos `.glb` com animações, ou baixe do Mixamo (FBX/GLB) e peça: *"use o modelo X e reaproveite as animações Y via retarget"*.
- Clique num asset para anexá-lo à próxima mensagem.
- Sem assets, a IA usa o `Humanoid`, `pixelArt()`, primitivas e `audio.synth()`.

## Configurações

- **Claude Code:** permissão `acceptEdits` por padrão (edita arquivos, mas não roda shell sem aprovação). `bypassPermissions` libera tudo.
- **Codex:** sandbox `workspace-write` por padrão.
- Variáveis de ambiente: `WOMB_PORT` (4777), `WOMB_HOST` (127.0.0.1), `OPENROUTER_API_KEY`.

## Próximos passos possíveis

Física rígida (Rapier/WASM), navmesh e IA de NPCs, motion matching, ragdoll, editor visual de state machine e timeline de
animação, geração de assets por IA (imagem, áudio, 3D), mocap multi-câmera e de mãos/rosto, build iOS.
