import { BedDouble, Bath, ImageOff, MapPin, Ruler } from "lucide-react";
import { formatDate, formatMoney } from "@/lib/utils";
import { photosInPublishOrder, type ListingFields } from "@/lib/listing-publishing";

/**
 * How a saved draft will look on the marketing site: the Current Listings card
 * and the listing's detail page (cover plus up to two more photos). An
 * approximation for review, not the website's own code.
 */

export interface PreviewPhoto {
  url: string | null;
  alt_text: string;
  cover: boolean;
}

export interface PreviewFacts {
  bedrooms: number;
  bathrooms: number;
  sqft: number | null;
  city: string | null;
  state: string | null;
  typeLabel: string | null;
}

function factsLine(facts: PreviewFacts): string[] {
  return [
    `${facts.bedrooms} bd`,
    `${facts.bathrooms} ba`,
    facts.sqft ? `${facts.sqft.toLocaleString()} sq ft` : null,
  ].filter((x): x is string => Boolean(x));
}

export function ListingPreview({
  fields,
  photos,
  facts,
}: {
  fields: ListingFields;
  photos: PreviewPhoto[];
  facts: PreviewFacts;
}) {
  const ordered = photosInPublishOrder(photos).slice(0, 3);
  const cover = ordered[0] ?? null;
  const place = [fields.neighborhood, facts.city, facts.state].filter(Boolean).join(", ");
  const headline = fields.headline?.trim() || "Add a headline";
  const rent = fields.market_rent != null && fields.market_rent > 0 ? `${formatMoney(fields.market_rent)}/mo` : "Rent not set";

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
      <section aria-label="Listing card preview" className="flex min-w-0 flex-col gap-2">
        <h3 className="lg-caption font-medium uppercase tracking-wide text-muted-foreground">Card on Current Listings</h3>
        <article className="overflow-hidden rounded-md border border-border bg-card">
          <PhotoBox photo={cover} className="aspect-[4/3]" />
          <div className="flex flex-col gap-1 p-3">
            <p className="lg-section">{rent}</p>
            <p className="lg-body-medium break-words">{headline}</p>
            <p className="lg-caption text-muted-foreground">{factsLine(facts).join(" · ")}</p>
            {place ? <p className="lg-caption text-muted-foreground">{place}</p> : null}
          </div>
        </article>
      </section>

      <section aria-label="Listing page preview" className="flex min-w-0 flex-col gap-2">
        <h3 className="lg-caption font-medium uppercase tracking-wide text-muted-foreground">Listing page</h3>
        <article className="flex min-w-0 flex-col gap-4 rounded-md border border-border bg-card p-4">
          <div className="grid gap-2 sm:grid-cols-[2fr_1fr]">
            <PhotoBox photo={cover} className="aspect-[4/3] rounded-sm sm:row-span-2" />
            <PhotoBox photo={ordered[1] ?? null} className="hidden aspect-[4/3] rounded-sm sm:flex" />
            <PhotoBox photo={ordered[2] ?? null} className="hidden aspect-[4/3] rounded-sm sm:flex" />
          </div>
          <div className="flex flex-col gap-1">
            <h4 className="lg-title break-words">{headline}</h4>
            <p className="lg-section">{rent}</p>
            {place ? (
              <p className="lg-caption flex items-center gap-1 text-muted-foreground">
                <MapPin aria-hidden className="size-3.5" /> {place}
              </p>
            ) : null}
          </div>
          <ul className="flex flex-wrap gap-4 text-sm text-muted-foreground">
            <li className="flex items-center gap-1.5">
              <BedDouble aria-hidden className="size-4" /> {facts.bedrooms} bedrooms
            </li>
            <li className="flex items-center gap-1.5">
              <Bath aria-hidden className="size-4" /> {facts.bathrooms} bathrooms
            </li>
            {facts.sqft ? (
              <li className="flex items-center gap-1.5">
                <Ruler aria-hidden className="size-4" /> {facts.sqft.toLocaleString()} sq ft
              </li>
            ) : null}
            {facts.typeLabel ? <li>{facts.typeLabel}</li> : null}
          </ul>
          {fields.available_on ? (
            <p className="text-sm">Available {formatDate(fields.available_on)}</p>
          ) : (
            <p className="text-sm">Available now</p>
          )}
          <p className="whitespace-pre-line break-words text-sm">
            {fields.description?.trim() || "Add a description."}
          </p>
          <p className="lg-caption text-muted-foreground">
            Inquiries go to your leasing contact. The email and phone are never shown on this page.
          </p>
        </article>
      </section>
    </div>
  );
}

function PhotoBox({ photo, className }: { photo: PreviewPhoto | null; className?: string }) {
  return (
    <div className={`flex items-center justify-center overflow-hidden bg-muted ${className ?? ""}`}>
      {photo?.url ? (
        <img src={photo.url} alt={photo.alt_text} className="size-full object-cover" />
      ) : (
        <ImageOff aria-hidden className="size-6 text-muted-foreground" />
      )}
    </div>
  );
}
