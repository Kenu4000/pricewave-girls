import { OwnedProducts } from "@/app/owned/OwnedProducts";

export default function OwnedPage() {
  return (
    <section className="product-list-page">
      <div className="list-heading"><h1>所持一覧</h1></div>
      <OwnedProducts />
    </section>
  );
}
