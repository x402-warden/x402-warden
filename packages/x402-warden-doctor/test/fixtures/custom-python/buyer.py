from solders.keypair import Keypair

async def pay(response, processor, wallet_keypair: Keypair):
    if response.status_code == 402:
        requirement = response.json()
        signature = await processor.sign_and_send_transaction(requirement, wallet_keypair)
        return {"X-Payment-Authorization": signature}
