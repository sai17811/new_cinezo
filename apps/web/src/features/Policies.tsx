import { useParams } from "react-router-dom";
const pages: Record<string, { title: string; body: string }> = {
  terms: {
    title: "Ordering terms",
    body: "Choose a store, review your seat or counter pickup choice, and check your total before paying. Orders depend on availability and the show’s ordering window. Your order receipt identifies the selling store.",
  },
  privacy: {
    title: "Privacy",
    body: "Cinezo uses the seat, cart, payment references and order updates to fulfil your order, resolve problems and reconcile the store’s payment. Your browser uses a private tracking cookie to reopen your order. Store staff see the details needed for their role.",
  },
  refunds: {
    title: "Cancellations and refunds",
    body: "You can cancel an accepted payment before preparation begins. When a store declines an order, Cinezo records a refund request. Use your order receipt to check the refund status. For a missing or incorrect item, report the issue from order tracking.",
  },
  contact: {
    title: "Contact the store",
    body: "Open your current order and choose Report a problem. Include the item or handoff issue. If you no longer have access to your order, take your order code and payment reference to the theatre counter.",
  },
};
export default function Policies() {
  const key = useParams().page ?? "",
    copy = pages[key];
  return (
    <div className="policy-page">
      <section>
        <h1>{copy?.title ?? "Page unavailable"}</h1>
        <p>{copy?.body}</p>
        <small>
          Pilot information · seller-specific policies require approval before
          live ordering.
        </small>
      </section>
    </div>
  );
}
