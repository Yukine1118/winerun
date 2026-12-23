import { JsonLd } from "@/components/JsonLd";
import { websiteJsonLd } from "@/lib/site";
import { HomeScreen } from "./home-screen";

export default function HomePage() {
  return (
    <>
      <JsonLd data={websiteJsonLd()} />
      <HomeScreen />
    </>
  );
}
