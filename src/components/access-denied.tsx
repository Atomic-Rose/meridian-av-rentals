import { ButtonLink, EmptyState, PageHeading } from "./ui";

export function AccessDenied({ message, href, linkText }: { message: string; href: string; linkText: string }) {
  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
      <PageHeading title="No access" action={<ButtonLink href={href}>{linkText}</ButtonLink>} />
      <EmptyState>{message}</EmptyState>
    </main>
  );
}
