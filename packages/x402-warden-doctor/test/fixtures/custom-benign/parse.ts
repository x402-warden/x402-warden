export async function inspect(response) {
  if (response.status === 402) return response.json();
}
