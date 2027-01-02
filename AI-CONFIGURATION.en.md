# AI API Configuration Guide

[简体中文](AI-CONFIGURATION.md) | English

> **Language note**: The software interface itself remains in Simplified Chinese; this English guide does not mean the interface has been localized. On-screen labels are quoted in Chinese exactly as they appear, with English explanations in parentheses.

AI conversations in Dahuang Jiuqiu require your own model service. The project does not bundle any real or test keys and does not cover your API costs.

Default settings page in the portable package:

```text
http://127.0.0.1:3100/user-settings.html
```

In source-code development mode, the default is `http://localhost:3000/user-settings.html`; if you changed the port, use the actual address shown in the startup window.

If the page does not open, first confirm that the local backend is running and that you are logged in to the local account (first startup automatically creates an administrator account; see [packaging/说明.en.txt](packaging/说明.en.txt) / [简体中文](packaging/说明.txt)).

## 1. What you need

You only need three things:

1. **API Key**: create one yourself in your model provider's console.
2. **API Base URL**: the root URL of the OpenAI-compatible endpoint provided by your provider (chat and embedding models are configured differently; see below).
3. **Model ID**: the actual model name used by the provider, not its display name.

We recommend using a **dedicated, revocable key with a spending cap**. Do not send your key to other players, write it in an Issue, show it in screenshots, or commit it to Git.

## 2. First-time setup

1. Start Dahuang Jiuqiu and log in.
2. Open the settings page above according to how you run the software.
3. Find **「🤖 AI 配置」** (AI Configuration).
4. The page recommends DeepSeek by default (model `deepseek-flash`, Base URL `https://api.deepseek.com/v1`). Enter your own **API key**. To use another provider, expand/select the provider, model, and Base URL; if the model you need is not listed, choose **「✏️ 自定义模型...」** (Custom model...) and enter the exact model ID. The default recommendation is only a convenient starting point; **model IDs and availability are subject to the provider's console and your own account**. This version has not validated any default model with a real key; if you are told that the model does not exist or that you lack permission, switch to a model your account can actually use.
5. Click **「保存并测试」** (Save and test): it **saves the current entries first and tests only after saving succeeds**; a successful test means the current entries have been saved and the connection succeeded. If saving fails, it will not test the old configuration. You can also click **「仅保存」** (Save only) to save without testing.
6. Return to the main interface and start a real conversation to confirm that replies work.

> When the key has not been changed (the key field is empty or shows `***`), the test uses the **saved configuration**; when you enter a new key, URL, or model, the test uses the **current entries**. Do not treat `***` as a real key.

### Common examples

The following are only endpoint and model examples; they do not imply free credits or guarantee availability for your account:

| Provider | Base URL | Example model |
|:--|:--|:--|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-flash` (default recommendation on the page; refer to the provider's console) |
| SiliconFlow | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Moonshot | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| Alibaba Cloud compatible mode | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |

Other services that are compatible with the OpenAI `chat/completions` format can also use a custom provider. Native APIs such as Anthropic and Google, if they are not in OpenAI-compatible format, require a corresponding proxy or adapter layer and cannot be used directly as the same endpoint.

### How to enter the chat Base URL

We recommend entering the URL up to `/v1`, for example:

```text
https://api.deepseek.com/v1
```

The backend appends `/v1/chat/completions`. If you enter a full `/chat/completions` address, the backend will not append it again. Do not write `/v1/v1`.

## 3. Testing versus saving

- The primary action on the user settings page is **「保存并测试」** (Save and test): **it saves the current entries first and tests only after saving succeeds**; there is also **「仅保存」** (Save only).
- If saving fails, the old configuration is not tested; when 「保存并测试」 reports a successful test, the current entries have already been saved.
- When a new key, URL, or model is entered, the test uses the **current entries**; when the key is left empty or shown as `***`, the test uses the **saved configuration**.
- To change the key after saving, enter the new key and click 「保存并测试」 again; do not treat `***` as a real key.

## 4. Settings you can leave alone for now

For your first play session, you only need to configure the chat model.

- **「配置预设」** (Configuration presets): optional; used to save multiple sets of connections and parameters.
- **「AI 能力」** (AI capabilities): movement narrative is enabled by default; turning it off falls back to template-based handling.
- The embedding model and voice settings under **「高级设置」** (Advanced settings) are optional advanced features, not required for a first conversation.
- Context defaults to 36 turns / 450000 tokens (adjustable in the main-window settings, with plain-language explanations); the main-window settings can also show the DeepSeek balance and a token reference for the “most recent reply” (not a billing ledger).

Leave generation parameters at their defaults; adjust temperature, maximum output, and the context budget once you are familiar with them.

## 4a. Configuring embeddings and voice as needed

A first conversation only requires a chat model. If you need semantic retrieval or character voice, open **「⚙️ 高级设置」** (Advanced settings) on the settings page.

### Embedding model (optional)

The page currently recommends SiliconFlow by default. Create and enter your own SiliconFlow API key:

- Provider: `硅基流动 (SiliconFlow)`.
- Model: `BAAI/bge-large-zh-v1.5`, whose actual output dimension is **1024**.
- Alternatively, choose `BAAI/bge-m3`, whose actual output dimension is also **1024**.
- Base URL: `https://api.siliconflow.cn/v1/embeddings` (**must be the full endpoint, including the trailing `/embeddings`**).
- Click **「🔌 测试连接」** (Test connection); after it succeeds, click **「💾 保存向量配置」** (Save embedding configuration).

> **Dimension note**: The current default dimension is **1024**. If an old configuration or page still shows `768`, change it manually to **1024** before saving; both `BAAI/bge-large-zh-v1.5` and `BAAI/bge-m3` use **1024**. The dimension must match the model's actual output, or vector validation will fail.
>
> **URL note**: The embedding model and chat model use different Base URL conventions. The embedding endpoint **does not automatically append `/embeddings`**; enter the full endpoint directly. Entering a root address such as `/v1` will fail. Free credits, billing, and availability are subject to the provider's current rules.
>
> **Auth-failure circuit breaker**: If the embedding endpoint returns 401/403, the same endpoint and model will pause repeated requests for about **60 seconds**; other 4xx errors (except 408 timeout and 429 rate limit) are not retried with pointless backoff either. On 401/403, check the key, permissions, quota, and endpoint first, then test again after correcting them.

When **「启用向量检索」** (Enable vector retrieval) is turned off, the current implementation falls back to keyword-only matching.

### Voice dubbing (optional)

The page currently recommends MiMo. Create and enter your own MiMo API key:

- Provider: `小米 MiMo TTS（推荐）` — Xiaomi MiMo TTS (recommended).
- Model: `mimo-v2.5-tts`.
- Base URL: `https://api.xiaomimimo.com/v1`.
- For the default voice, you can start with `系统默认` (System default), then choose other preset voices as needed.
- Click **「🔌 试听/测试连接」** (Audition/Test connection); after it succeeds, click **「💾 保存语音配置」** (Save voice configuration).

Character voice is enabled only after you tick **「启用语音配音」** (Enable voice dubbing); when it is off, only text is used. If you do not want to configure a voice service, you can also choose the browser-native fallback provided on the page. Free credits and billing are subject to the provider's current rules.

## 5. Troubleshooting failures

| Symptom | Check first |
|:--|:--|
| API key not configured | Have you entered and saved the key? `***` only indicates a saved, masked state. |
| 401 / 403 | Is the key correct, enabled, and does it have permission and quota? Embedding 401/403 triggers a ~60-second auth circuit breaker; correct the key and wait briefly before retesting. |
| Model does not exist / 400 | Does the model ID exactly match the provider's console? Is the default recommended model available to your account? |
| 404 | Is the chat Base URL correct, does it duplicate `/v1`, or is it actually a web page address? Does the embedding Base URL lack the trailing `/embeddings`? |
| Timeout | Local network, provider status, and proxy; try again later. |
| Test succeeds but the game does not reply | A successful 「保存并测试」 means the current configuration is saved; confirm that you have returned to the main interface and started a new conversation. If you only clicked 「仅保存」, test the connection separately. |
| Embedding test succeeds but retrieval still errors | Is the saved dimension the model's actual dimension (`bge-large-zh-v1.5` and `bge-m3` are both 1024)? Did you restart/reload after saving? |

When troubleshooting, do not put real keys in logs, screenshots, or issue reports.

## 6. Privacy and costs

- API calls are handled by the provider you choose, subject to its billing and privacy policies.
- The local backend stores your configuration; the browser may also retain local configuration for form autofill. Be careful about saving long-lived keys on shared computers.
- We recommend using dedicated, capped, revocable keys and rotating them regularly in the provider's console.
- Dahuang Jiuqiu itself, its public code, and your private API key are separate; keys are not public content.
- The portable package listens only on the local loopback interface by default, but you should still store long-lived keys only on trusted computers. If you need to give a key to someone else, prefer a revocable temporary key.
