import { GoogleGenAI, ThinkingLevel, type GenerateContentConfig } from "@google/genai";
import {
  TransientRecognitionError,
  type ReceiptRecognizer,
  type RecognizeRequest,
  type RecognizeResponse,
} from "./types";

/**
 * 是不是「今天的額度用完了」。
 *
 * 同樣是 429,但跟每分鐘限流不同:等幾秒再試一定還是失敗,要等到額度重置
 * (免費方案每個模型每天的次數很少,實測是 20 次)。不能當成暫時性錯誤重試。
 */
function isDailyQuotaExhausted(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  return msg.includes("perday") || msg.includes("per day");
}

/** 是不是每分鐘限流(每天的額度用完是另一回事,見上面) */
function isRateLimited(err: unknown): boolean {
  if ((err as { status?: number })?.status === 429) return true;
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("rate limit") ||
    msg.includes("quota") ||
    msg.includes("resource_exhausted")
  );
}

/** 判斷是不是「再試一次可能就好」的錯誤(限流、逾時、供應商 5xx) */
function isTransient(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (typeof status === "number") return status === 408 || status === 429 || status >= 500;
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  return (
    isRateLimited(err) ||
    msg.includes("unavailable") ||
    msg.includes("deadline") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted") ||
    msg.includes("etimedout") ||
    msg.includes("econnreset") ||
    msg.includes("fetch failed")
  );
}

/**
 * 單次呼叫的逾時。
 *
 * 免費額度的回應時間起伏很大:同一張單據量過 2–8 秒,也量過 40–60 秒。逾時設太短,慢的時段會每一張都辨識失敗 ——
 * 第一版設 15 秒就踩到了。這個值要跟重試次數、`maxDuration` 一起算,
 * 見 core 的 `recognition-pacing.ts`。
 */
const REQUEST_TIMEOUT_MS = 90_000;

/**
 * 模型的思考程度壓到低。
 *
 * 正式環境 25 張單據的用量:輸出欄位平均兩百多個 token,預設的「思考」卻用掉
 * 1,000 到 3,900 個 —— 等待時間大多花在這裡。照抄單據不需要推理,唯一要推理的
 * 年份換算已經移到 core(`resolvePrintedYear`)。
 */
const THINKING: Pick<GenerateContentConfig, "thinkingConfig"> = {
  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
};

/**
 * Google Gemini 辨識實作(@google/genai,Google AI Studio 金鑰)。
 *
 * 用 responseMimeType + responseJsonSchema 走 structured output:模型被迫回
 * 合法 JSON,省掉「從自然語言裡挖欄位」這種脆弱的解析。temperature 設 0 ——
 * 這是擷取任務不是創作,要的是同一張單據每次讀出同一個答案。
 */
export function createGeminiRecognizer(options: {
  apiKey: string;
  model: string;
}): ReceiptRecognizer {
  // 逾時一定要設:辨識跑在有執行時間上限的 function 裡(ADR-0010),一次掛住的
  // 呼叫會把重試的時間全部吃掉,單據就卡在「辨識中」直到被判定為孤兒
  const ai = new GoogleGenAI({
    apiKey: options.apiKey,
    httpOptions: { timeout: REQUEST_TIMEOUT_MS },
  });

  return {
    id: `gemini:${options.model}`,

    async recognize(request: RecognizeRequest): Promise<RecognizeResponse> {
      let text: string;
      let usage: RecognizeResponse["usage"];

      try {
        const generate = (extra: GenerateContentConfig) =>
          ai.models.generateContent({
            model: options.model,
            contents: [
              {
                role: "user",
                parts: [
                  { inlineData: { mimeType: request.mimeType, data: request.imageBase64 } },
                  { text: request.prompt },
                ],
              },
            ],
            config: {
              responseMimeType: "application/json",
              responseJsonSchema: request.jsonSchema,
              temperature: 0,
              ...extra,
            },
          });
        // GEMINI_MODEL 可以換,不是每個模型都收這個設定;不收時會回 400,改用模型預設再試
        const response = await generate(THINKING).catch((err: unknown) => {
          if ((err as { status?: number })?.status !== 400) throw err;
          console.warn(`[辨識] ${options.model} 回 400,改用預設的思考程度重試`);
          return generate({});
        });

        text = response.text ?? "";
        const u = response.usageMetadata;
        usage = u
          ? {
              inputTokens: u.promptTokenCount,
              outputTokens: u.candidatesTokenCount,
              thinkingTokens: u.thoughtsTokenCount,
              totalTokens: u.totalTokenCount,
            }
          : undefined;
      } catch (err) {
        // 錯誤訊息可能夾帶請求內容,不整包往外拋(避免金鑰或影像進 log)
        const message = (err as Error)?.message ?? "未知錯誤";
        if (isDailyQuotaExhausted(err)) {
          throw new Error(
            "Gemini 今天的免費額度用完了。額度重置後(通常是隔天)再按「重新辨識」,或先手動填寫欄位。",
          );
        }
        if (isTransient(err)) {
          throw new TransientRecognitionError(`Gemini 暫時性錯誤:${message}`, err, isRateLimited(err));
        }
        throw new Error(`Gemini 呼叫失敗:${message}`);
      }

      if (text.trim() === "") {
        // 空回應多半是安全過濾或截斷,重試通常無效 —— 當作確定性失敗交人工
        throw new Error("Gemini 回傳空內容(可能被安全過濾或影像無法辨識)");
      }

      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error("Gemini 回傳的不是合法 JSON");
      }

      return { data, model: options.model, usage };
    },
  };
}
