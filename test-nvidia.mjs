import { getSystemPrompt } from './lib/prompt.js';

const NVIDIA_API_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';

async function run() {
  const apiKey = process.env.NVIDIA_API_KEY;
  const start = Date.now();
  console.log('Sending request to NVIDIA with model:', process.env.NVIDIA_MODEL);
  
  const payload = {
    model: process.env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct',
    max_tokens: Number(process.env.NVIDIA_MAX_TOKENS) || 1024,
    temperature: 0.2,
    top_p: 0.7,
    stream: false,
    messages: [
      { role: 'system', content: getSystemPrompt() },
      { role: 'user', content: 'Will my relationship work out?' }
    ],
  };

  try {
    const res = await fetch(NVIDIA_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer ' + apiKey,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    console.log(`Took ${Date.now() - start}ms`);
    if (!res.ok) console.error(data);
    else console.log(data.choices[0].message.content);
  } catch (err) {
    console.error(`Failed after ${Date.now() - start}ms`, err);
  }
}
run();
