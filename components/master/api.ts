export async function api<T = Record<string, unknown>>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && !(options.body instanceof FormData))
    headers.set('Content-Type', 'application/json');
  const response = await fetch(url, { ...options, headers });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401) window.location.assign('/');
    throw Object.assign(
      new Error(data.error || 'Não foi possível concluir a operação.'),
      { data, status: response.status },
    );
  }
  return data as T;
}
