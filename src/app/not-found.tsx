import { ButtonLink, EmptyState, PageHeading } from "@/components/ui";

export default function NotFound() {
  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
      <PageHeading title="Not found" action={<ButtonLink href="/catalog">Go to the catalog</ButtonLink>} />
      <EmptyState>We couldn’t find that page or rental. If it belongs to another account, sign in with that account.</EmptyState>
    </main>
  );
}
