export async function pay(response, wallet, fetch) {
  if (response.status !== 402) return response;
  const requirement = (await response.json()).accepts[0];
  const signature = await wallet.signTypedData(requirement);
  return fetch('/paid', { headers: { 'X-PAYMENT': signature } });
}
