"use client";

import { APP_BRAND } from "@/lib/config/brand";

interface BrandLogoProps {
  readonly inverted?: boolean;
  readonly compact?: boolean;
}

export function BrandLogo({ inverted = false, compact = false }: BrandLogoProps) {
  const isDefaultClearCod = APP_BRAND.name === "ClearCOD";

  return (
    <span className="inline-flex items-center gap-2.5">
      {APP_BRAND.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={APP_BRAND.logoUrl}
          alt=""
          width={32}
          height={32}
          className="h-8 w-8 rounded-lg object-contain"
        />
      ) : (
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg shadow-xs ${
            inverted
              ? "bg-[#1D4ED8] text-white"
              : "bg-[#0B1B34] text-white dark:bg-[#1D4ED8]"
          }`}
          aria-hidden="true"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect
              x="2.5"
              y="3.5"
              width="15"
              height="13"
              rx="2.5"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              d="M6.5 10.25L8.9 12.6L13.75 7.5"
              stroke={inverted ? "#BFDBFE" : "#60A5FA"}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      )}

      {!compact && (
        <span
          className={`text-lg font-semibold tracking-tight ${
            inverted ? "text-white" : "text-[#0B1B34] dark:text-white"
          }`}
        >
          {isDefaultClearCod ? (
            <>
              Clear
              <span className={inverted ? "text-blue-400" : "text-[#1D4ED8] dark:text-blue-400"}>
                COD
              </span>
            </>
          ) : (
            APP_BRAND.name
          )}
        </span>
      )}
    </span>
  );
}
