import type {
  ChangedElement,
  ElementAppearance,
  ElementStateRow,
  JourneyId,
  StepId,
  VisualBlobRef,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";

import { elementTitle, stateNames } from "./visualDiffModel";
import { VisualCropImage } from "./VisualCropImage";

type ResolveBlobUrl = (ref: VisualBlobRef) => string;

const STATE_CROP_PADDING = 12;
const STATE_CROP_MAX_ZOOM = 3;
const PAGE_CROP_PADDING = 48;

function ElementHeading(props: { readonly element: ChangedElement }) {
  const { element } = props;
  return (
    <header className="flex min-w-0 flex-col gap-0.5">
      <h4 className="truncate text-sm font-medium">{elementTitle(element)}</h4>
      <span className="truncate font-mono text-2xs text-muted-foreground">
        {element.source.file}:{element.source.startLine}
      </span>
    </header>
  );
}

function MissingSide(props: { readonly missing: ElementStateRow["missing"] }) {
  return (
    <p className="flex min-h-16 items-center justify-center rounded-md border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
      {props.missing === "base-not-captured" ? (
        <T>Not captured before this change. Only the new version was recorded in this state.</T>
      ) : props.missing === "base-not-rendered" ? (
        <T>Not on screen before this change.</T>
      ) : (
        <T>Not on screen after this change.</T>
      )}
    </p>
  );
}

function StateRowView(props: {
  readonly row: ElementStateRow;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  const gt = useGT();
  const { row } = props;
  const label = stateNames(row.states);
  return (
    <li data-testid="visual-state-row" className="flex flex-col gap-2">
      <span className="text-xs font-medium">{label}</span>
      <div className="grid grid-cols-2 gap-3">
        <figure className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-2xs text-muted-foreground">
            <T>Before</T>
          </figcaption>
          {row.base === null ? (
            <MissingSide missing={row.missing ?? "base-not-rendered"} />
          ) : (
            <VisualCropImage
              crop={row.base}
              alt={gt`Before, ${label}`}
              padding={STATE_CROP_PADDING}
              maxZoom={STATE_CROP_MAX_ZOOM}
              resolveBlobUrl={props.resolveBlobUrl}
            />
          )}
        </figure>
        <figure className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-2xs text-muted-foreground">
            <T>After</T>
          </figcaption>
          {row.head === null ? (
            <MissingSide missing="head-not-rendered" />
          ) : (
            <VisualCropImage
              crop={row.head}
              alt={gt`After, ${label}`}
              padding={STATE_CROP_PADDING}
              maxZoom={STATE_CROP_MAX_ZOOM}
              resolveBlobUrl={props.resolveBlobUrl}
            />
          )}
        </figure>
      </div>
    </li>
  );
}

function NoElements() {
  return (
    <p className="p-4 text-sm text-muted-foreground">
      <T>No changed element was found on screen in the captured journeys.</T>
    </p>
  );
}

export function VisualStatesView(props: {
  readonly elements: ReadonlyArray<ChangedElement>;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  if (props.elements.length === 0) return <NoElements />;
  return (
    <div className="flex flex-col gap-3">
      {props.elements.map((element) => (
        <section
          key={element.elementId}
          data-testid="visual-element-states"
          className="flex flex-col gap-3 rounded-lg border border-border/60 p-3"
        >
          <ElementHeading element={element} />
          {element.states.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No state of this element looks different after the change.</T>
            </p>
          ) : (
            <ol className="flex flex-col gap-4">
              {element.states.map((row) => (
                <StateRowView
                  key={row.states.join()}
                  row={row}
                  resolveBlobUrl={props.resolveBlobUrl}
                />
              ))}
            </ol>
          )}
          {element.sameStates.length === 0 ? null : (
            <p data-testid="visual-same-states" className="text-xs text-muted-foreground">
              {element.sameStates.length === 1 ? (
                <T>
                  Same before and after in 1 state: <Var>{stateNames(element.sameStates)}</Var>
                </T>
              ) : (
                <T>
                  Same before and after in <Var>{element.sameStates.length}</Var> states:{" "}
                  <Var>{stateNames(element.sameStates)}</Var>
                </T>
              )}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}

function AppearanceCard(props: {
  readonly appearance: ElementAppearance;
  readonly resolveBlobUrl: ResolveBlobUrl;
  readonly onOpen: (journeyId: JourneyId, stepId: StepId) => void;
}) {
  const gt = useGT();
  const { appearance } = props;
  const count = appearance.instances.length;
  const schemes =
    appearance.colorSchemes.length > 1
      ? gt`light and dark`
      : appearance.colorSchemes[0] === "dark"
        ? gt`dark`
        : gt`light`;
  return (
    <li className="flex">
      <button
        type="button"
        data-testid="visual-appearance-card"
        className="flex w-full flex-col gap-2 rounded-lg border border-border/60 p-2 text-left hover:bg-accent"
        onClick={() => props.onOpen(appearance.journeyId, appearance.stepId)}
      >
        <VisualCropImage
          crop={appearance.crop}
          alt={appearance.route}
          padding={PAGE_CROP_PADDING}
          maxZoom={2}
          highlights={appearance.instances}
          resolveBlobUrl={props.resolveBlobUrl}
        />
        <span className="truncate text-sm font-medium">{appearance.route}</span>
        <span className="text-xs text-muted-foreground">
          <T>
            <Var>{appearance.viewport.width}</Var> by <Var>{appearance.viewport.height}</Var>{" "}
            pixels, <Var>{schemes}</Var>
          </T>
        </span>
        <span className="text-xs">
          {count === 1 ? (
            <T>Appears once on this page</T>
          ) : (
            <T>
              Appears <Var>{count}</Var> times on this page
            </T>
          )}
          {appearance.side === "base" ? (
            <>
              {" "}
              <T>(before the change only)</T>
            </>
          ) : null}
        </span>
      </button>
    </li>
  );
}

export function VisualAppearancesView(props: {
  readonly elements: ReadonlyArray<ChangedElement>;
  readonly resolveBlobUrl: ResolveBlobUrl;
  readonly onOpenStep: (journeyId: JourneyId, stepId: StepId) => void;
}) {
  const visible = props.elements.filter((element) => element.appearances.length > 0);
  if (visible.length === 0) return <NoElements />;
  return (
    <div className="flex flex-col gap-5">
      {visible.map((element) => (
        <section
          key={element.elementId}
          data-testid="visual-appearances"
          className="flex flex-col gap-2"
        >
          <ElementHeading element={element} />
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {element.appearances.map((appearance) => (
              <AppearanceCard
                key={`${appearance.journeyId}/${appearance.stepId}`}
                appearance={appearance}
                resolveBlobUrl={props.resolveBlobUrl}
                onOpen={props.onOpenStep}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
