/** 首頁的 JSON-LD。用原生 script，並把 < 換成跳脫，避免被當成 HTML。 */
export function JsonLd({ data }: { data: object }) {
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
