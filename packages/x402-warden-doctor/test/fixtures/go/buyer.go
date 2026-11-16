package buyer
import x402 "github.com/x402-foundation/x402/go/v2"
func buyer() {
    client := x402.Newx402Client(Config{SpendControls: false, AllowedAssets: true})
    _ = client
}
