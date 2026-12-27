// T1 HTTP 客户端（Node）：外部 CLI/MCP 复用，经传输服务器调用真实画布。
export function createHttpClient(baseUrl, token) {
  return async function call(method, params) {
    const res = await fetch(`${baseUrl}/jsonrpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-board-token": token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method, params }),
      signal: AbortSignal.timeout(35000),
    });
    const data = await res.json();
    if (data.error) {
      const err = new Error(`[${data.error.code}] ${data.error.message}`);
      err.code = data.error.code;
      throw err;
    }
    return data.result;
  };
}
