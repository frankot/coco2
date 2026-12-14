import PageHeader from "../../_components/pageHeader";
import { CmsNav } from "./_components/CmsNav";

export default function CmsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader>CMS</PageHeader>
      <CmsNav />
      {children}
    </>
  );
}
