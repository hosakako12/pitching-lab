import React, { useEffect, useRef } from 'react';
import { uiTick } from '../audio/uiTick';
import {
  GRIP_STYLE_LIST, GRIP_STYLES, matchingVariant, PITCH_RECIPES, resolveGripStyle, variantsForRecipe,
} from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { centreActive } from './centreActive';
import { HandIcon } from './gripDiagrams';
import { PressBar } from './PressBar';

/** How the hand holds the ball. Combines freely with the seam placement of the next tab. */
export const GripStyleSelector: React.FC = () => {
  const input = usePitchStore((s) => s.input);
  const baseRecipeId = usePitchStore((s) => s.baseRecipeId);
  const style = resolveGripStyle(input);
  const lefty = input.lefty;
  const setGripStyle = usePitchStore((s) => s.setGripStyle);
  const applyVariant = usePitchStore((s) => s.applyVariant);
  const row = useRef<HTMLDivElement>(null);
  const variantRow = useRef<HTMLDivElement>(null);
  const variants = variantsForRecipe(baseRecipeId);
  const activeVariant = matchingVariant(baseRecipeId, input);
  const recipeName = PITCH_RECIPES.find((r) => r.id === baseRecipeId)?.nameJa ?? '';
  useEffect(() => centreActive(row.current), [style]);
  useEffect(() => centreActive(variantRow.current), [activeVariant?.id, baseRecipeId]);
  const spec = GRIP_STYLES[style];

  return (
    <div className="grips">
      {variants.length > 1 && (
        <div className="grip-variants" role="group" aria-label={`${recipeName}の握りバリエーション`} ref={variantRow}>
          {variants.map((v) => {
            const on = activeVariant?.id === v.id;
            return (
              <button
                key={v.id}
                type="button"
                className={on ? 'on' : ''}
                aria-pressed={on}
                onClick={() => {
                  if (!on) uiTick('pitch');
                  applyVariant(baseRecipeId, v.id);
                }}
              >
                {v.nameJa}
              </button>
            );
          })}
        </div>
      )}
      <div className="grip-row" role="radiogroup" aria-label="握り方" ref={row}>
        {GRIP_STYLE_LIST.map((g) => (
          <button
            key={g.id}
            type="button"
            role="radio"
            aria-checked={g.id === style}
            aria-label={g.nameJa}
            className={`grip ${g.id === style ? 'on' : ''}`}
            onClick={() => setGripStyle(g.id)}
          >
            <HandIcon gripStyle={g.id} lefty={lefty} />
            <span>{g.shortJa}</span>
          </button>
        ))}
      </div>
      <PressBar hint={activeVariant ? activeVariant.noteJa : spec.effectJa} />
    </div>
  );
};
