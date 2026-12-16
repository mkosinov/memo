'use client';

import React from 'react';

export interface Tab {
  id: string;
  label: React.ReactNode;
  sublabel?: React.ReactNode;
  color?: string;
}

interface TabNavProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (id: string) => void;
  /** Optional — hidden when absent (create mode renders no «+ Запись»). */
  onAddClick?: () => void;
  /**
   * Extra classes on the root (#808 acceptance: create mode passes
   * max-md:hidden — a single-tab strip adds nothing on a phone, the modal
   * title already says what the tab said).
   */
  className?: string;
}

export function TabNav({ tabs, activeTab, onTabChange, onAddClick, className }: TabNavProps) {
  return (
    <div
      data-testid="tab-nav"
      className={`flex flex-col w-44 border-r shrink-0
                 max-md:flex-row max-md:w-full max-md:border-r-0 max-md:border-b${className ? ` ${className}` : ''}`}
      style={{ borderColor: 'var(--line)', backgroundColor: 'var(--surface)' }}
    >
      <div className="flex flex-col gap-0.5 p-1.5 flex-1 overflow-y-auto max-md:flex-row max-md:overflow-x-auto max-md:overflow-y-hidden max-md:items-stretch">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => onTabChange(tab.id)}
            data-testid={tab.id === 'settings' ? 'tab-settings' : `tab-${tab.id}`}
            className={`text-left px-3 py-2 rounded-lg text-sm transition-colors
                        max-md:min-h-11 max-md:flex max-md:items-center max-md:whitespace-nowrap max-md:shrink-0 ${
              activeTab === tab.id
                ? 'bg-brand text-white font-medium'
                : 'text-ink-mid hover:bg-white/60'
            }`}
          >
            <div className="truncate">{tab.label}</div>
            {tab.sublabel && (
              <div
                className={`text-xs truncate mt-0.5 ${
                  activeTab === tab.id ? 'text-white/70' : 'text-ink-light'
                }`}
              >
                {tab.sublabel}
              </div>
            )}
          </button>
        ))}
      </div>

      {/* Add button at bottom — height matches ClientTab footer (py-3 + text content) */}
      {onAddClick && (
        <div
          className="px-4 py-3 border-t max-md:border-t-0 max-md:border-l max-md:px-2 max-md:py-1.5 max-md:flex max-md:items-center"
          style={{ borderColor: 'var(--line)' }}
        >
          <button
            onClick={onAddClick}
            aria-label="Добавить запись"
            data-testid="tab-add"
            className="w-full flex items-center justify-center gap-1 h-5 text-sm
                       max-md:h-11 max-md:min-w-11 max-md:px-3
                       text-ink-light hover:bg-white/60 hover:text-brand transition-colors"
          >
            + Запись
          </button>
        </div>
      )}
    </div>
  );
}
