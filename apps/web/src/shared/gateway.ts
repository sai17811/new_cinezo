import { api } from "./api";
type Result = { razorpay_payment_id: string; razorpay_signature: string };
type CheckoutConstructor = new (options: Record<string, unknown>) => {
  open(): void;
};
declare global {
  interface Window {
    Razorpay?: CheckoutConstructor;
  }
}
/** Razorpay checkout for an order or cart; `base` is its API path, e.g. "/baskets/<id>". */
export async function openCheckout(base: string) {
  const options = await api<Record<string, unknown>>(
    base + "/gateway",
    "POST",
  );
  if (!window.Razorpay)
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.onload = () => resolve();
      script.onerror = () => reject(Error("Checkout unavailable"));
      document.head.append(script);
    });
  const SDK = window.Razorpay;
  if (!SDK) throw Error("Checkout unavailable");
  await new Promise<void>((resolve, reject) =>
    new SDK({
      ...options,
      name: "Cinezo",
      handler: (r: Result) => {
        api(base + "/verify", "POST", {
          payment: r.razorpay_payment_id,
          signature: r.razorpay_signature,
        }).then(() => resolve(), reject);
      },
      modal: { ondismiss: () => resolve() },
    }).open(),
  );
}
