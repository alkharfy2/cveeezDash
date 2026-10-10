'use client';

import { useState, useEffect, useRef } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Search, UserPlus, Check, Clock, DollarSign } from 'lucide-react';
import { useFirestore } from '@/firebase';
import { findClientsByName, findClientByPhone } from '@/lib/clients-service';
import type { Client } from '@/lib/types';
import { cn } from '@/lib/utils';

interface ClientSelectorProps {
  onClientSelected: (client: Client | null) => void;
  selectedClient: Client | null;
  disabled?: boolean;
}

export function ClientSelector({
  onClientSelected,
  selectedClient,
  disabled = false,
}: ClientSelectorProps) {
  const firestore = useFirestore();
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<Client[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const searchTimeoutRef = useRef<NodeJS.Timeout>();
  const containerRef = useRef<HTMLDivElement>(null);

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setShowResults(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Search clients
  useEffect(() => {
    if (!searchTerm || searchTerm.length < 2) {
      setSearchResults([]);
      setShowResults(false);
      return;
    }

    // Clear previous timeout
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    // Debounce search
    searchTimeoutRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        // Try to search by phone first (exact match)
        const isPhone = /^[0-9+]+$/.test(searchTerm);

        if (isPhone) {
          const clientByPhone = await findClientByPhone(firestore, searchTerm);
          if (clientByPhone) {
            setSearchResults([clientByPhone]);
          } else {
            setSearchResults([]);
          }
        } else {
          // Search by name
          const clients = await findClientsByName(firestore, searchTerm);
          setSearchResults(clients);
        }
        setShowResults(true);
      } catch (error) {
        console.error('[ClientSelector] Error searching clients:', error);
        setSearchResults([]);
      } finally {
        setIsSearching(false);
      }
    }, 300);

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [searchTerm, firestore]);

  const handleSelectClient = (client: Client) => {
    onClientSelected(client);
    setSearchTerm(client.name);
    setShowResults(false);
  };

  const handleClearClient = () => {
    onClientSelected(null);
    setSearchTerm('');
    setSearchResults([]);
  };

  return (
    <div ref={containerRef} className="space-y-2 relative">
      <div className="flex items-center justify-between">
        <Label htmlFor="clientSearch">
          البحث عن عميل موجود
          {selectedClient && (
            <Badge variant="outline" className="ml-2 gap-1">
              <Check className="h-3 w-3" />
              تم الاختيار
            </Badge>
          )}
        </Label>
        {selectedClient && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleClearClient}
            disabled={disabled}
          >
            عميل جديد
            <UserPlus className="h-4 w-4 mr-1" />
          </Button>
        )}
      </div>

      <div className="relative">
        <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          id="clientSearch"
          placeholder="ابحث بالاسم أو رقم الهاتف..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          onFocus={() => {
            if (searchResults.length > 0) {
              setShowResults(true);
            }
          }}
          disabled={disabled || !!selectedClient}
          className="pr-10"
        />
      </div>

      {/* Search Results Dropdown */}
      {showResults && searchResults.length > 0 && !selectedClient && (
        <Card className="absolute z-50 w-full mt-1 max-h-80 overflow-y-auto shadow-lg">
          <div className="p-2 space-y-1">
            {searchResults.map((client) => (
              <button
                key={client.id}
                type="button"
                onClick={() => handleSelectClient(client)}
                className={cn(
                  'w-full text-right p-3 rounded-md hover:bg-accent transition-colors',
                  'border border-transparent hover:border-border'
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold truncate">{client.name}</div>
                    <div className="text-sm text-muted-foreground truncate">
                      {client.phone}
                      {client.email && ` • ${client.email}`}
                    </div>
                    {client.jobTitle && (
                      <div className="text-xs text-muted-foreground mt-1">
                        {client.jobTitle}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1 text-xs text-muted-foreground shrink-0">
                    <Badge variant="secondary" className="gap-1">
                      <Clock className="h-3 w-3" />
                      {client.totalTasks} مهمة
                    </Badge>
                    {client.totalSpent > 0 && (
                      <Badge variant="outline" className="gap-1">
                        <DollarSign className="h-3 w-3" />
                        {client.totalSpent.toLocaleString('en-US')} ج.م
                      </Badge>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </Card>
      )}

      {/* No results */}
      {showResults && searchResults.length === 0 && !isSearching && searchTerm.length >= 2 && (
        <Card className="absolute z-50 w-full mt-1 shadow-lg">
          <div className="p-4 text-center text-sm text-muted-foreground">
            لم يتم العثور على عميل بهذا الاسم أو الرقم
            <div className="mt-2">
              <UserPlus className="h-8 w-8 mx-auto opacity-50" />
            </div>
          </div>
        </Card>
      )}

      {/* Loading */}
      {isSearching && (
        <Card className="absolute z-50 w-full mt-1 shadow-lg">
          <div className="p-4 text-center text-sm text-muted-foreground">
            جاري البحث...
          </div>
        </Card>
      )}

      {/* Selected Client Info */}
      {selectedClient && (
        <Card className="p-4 bg-primary/5 border-primary/20">
          <div className="space-y-2">
            <div className="flex items-start justify-between">
              <div className="flex-1">
                <div className="font-semibold text-lg">{selectedClient.name}</div>
                <div className="text-sm text-muted-foreground">
                  {selectedClient.phone}
                  {selectedClient.email && ` • ${selectedClient.email}`}
                </div>
                {selectedClient.jobTitle && (
                  <div className="text-sm text-muted-foreground mt-1">
                    {selectedClient.jobTitle}
                  </div>
                )}
              </div>
              <div className="flex flex-col gap-1 items-end">
                <Badge variant="secondary" className="gap-1">
                  <Clock className="h-3 w-3" />
                  {selectedClient.totalTasks} مهمة
                </Badge>
                <Badge variant="outline" className="gap-1">
                  {selectedClient.completedTasks} مكتملة
                </Badge>
              </div>
            </div>

            {selectedClient.notes && (
              <div className="text-xs text-muted-foreground pt-2 border-t">
                <strong>ملاحظات:</strong> {selectedClient.notes}
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
