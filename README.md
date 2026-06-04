# pi-toolcall-normalizer

Extension Pi qui surcharge des providers existants pour normaliser les tool calls émis en texte brut dans les streams OpenAI-compatibles.

L'extension ne définit pas la remote, l'API key, ni la liste des modèles. Ces informations restent dans :

```text
~/.pi/agent/models.json
```

Elle ne configure que le parsing des tool calls par regex, par provider et par modèle.

## Objectif

Convertir un tool call brut, par exemple Gemma 4 via vLLM :

```text
<|tool_call>call:ls{path:<|"|>.<|"|>}<tool_call|>
```

en événement Pi `toolCall`, afin que Pi exécute réellement l'outil au lieu d'afficher le texte brut.

## Configuration

La configuration de normalisation est lue au lancement depuis :

```text
~/.pi/toolcall-normalizer.json
```

Si le fichier n'existe pas, l'extension le crée avec cette configuration par défaut :

```json
{
  "providers": [
    {
      "providerId": "spark-local",
      "models": [
        {
          "modelId": "google/gemma-4-E2B-it",
          "toolCallRegex": "<\\|tool_call>call:([A-Za-z_]\\w*)\\{([\\s\\S]*?)\\}<tool_call\\|>",
          "argumentRegex": "([A-Za-z_]\\w*):(?:<\\|\"\\|>([\\s\\S]*?)<\\|\"\\|>|([^,}]*))",
          "flags": "",
          "maxBufferChars": 4096
        }
      ]
    }
  ]
}
```

`providerId` et `modelId` doivent exister dans `~/.pi/agent/models.json`. L'extension vérifie cela au lancement de Pi et échoue explicitement si une règle cible un provider ou modèle absent.

### Regex

`toolCallRegex` doit matcher un tool call complet. Elle peut utiliser :

- groupes nommés `(?<name>...)` et `(?<args>...)` ; ou
- groupes capturés 1 = nom outil, 2 = arguments.

`argumentRegex` doit matcher les arguments dans `args`. Elle peut utiliser :

- groupes nommés `(?<key>...)`, `(?<quoted>...)`, `(?<value>...)` ou `(?<bare>...)` ; ou
- groupes capturés compatibles avec le format Gemma : 1 = clé, 2 = valeur quoted, 3 = valeur bare.

Les valeurs sont castées en `string`, entier, float ou booléen `true` / `false`.

## Installation

```bash
cd /home/zedium/zedium-pi-extentions/pi-toolcall-normalizer
pnpm install
pnpm check
```

Charger l'extension dans Pi :

```bash
pi -e /home/zedium/zedium-pi-extentions/pi-toolcall-normalizer
```

Ou ajouter cette extension à votre configuration d'extensions Pi habituelle.

## Fonctionnement

Pour chaque provider configuré dans `~/.pi/toolcall-normalizer.json`, l'extension relit le provider correspondant dans `~/.pi/agent/models.json`, conserve sa remote (`baseUrl`, `apiKey`, `compat`) et ses modèles, puis ré-enregistre ces mêmes modèles avec une API custom de normalisation. Cette étape est nécessaire pour que Pi route effectivement le stream du modèle vers `streamSimple` au lieu du streamer natif `openai-completions`.

Le stream custom lit les chunks SSE OpenAI-compatible, bufferise le début de réponse jusqu'à matcher `toolCallRegex` ou atteindre `maxBufferChars`, puis émet :

- `toolcall_start`
- `toolcall_delta`
- `toolcall_end`
- `done` avec `reason: "toolUse"`

Si aucune règle ne cible le modèle courant, ou si aucun tool call regex n'est détecté avant `maxBufferChars`, le contenu est transmis comme texte normal.

## Test manuel

Dans Pi, avec `spark-local` configuré dans `~/.pi/agent/models.json` :

```text
/model
```

Sélectionner :

```text
Gemma 4 E2B IT (Spark Local)
```

Puis demander :

```text
Liste le répertoire courant.
```

Succès attendu :

- Pi exécute l'outil `ls`.
- Pi n'affiche plus le texte brut `<|tool_call>call:ls...`.

## Limites connues

- Normalisation du premier tool call complet en début de réponse.
- Streams OpenAI-compatible SSE uniquement.
- Les tool calls OpenAI natifs dans `delta.tool_calls` ne sont pas encore relayés.
- L'intégration runtime doit être validée dans une session Pi réelle avec le vLLM local actif.
