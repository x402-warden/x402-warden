from x402 import x402Client
client = x402Client(spend_controls=False, allowed_assets=True)
private_key = os.getenv('PRIVATE_KEY')
